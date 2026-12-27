/**
 * Finds the commercial breaks in finished recordings with Comskip, an external program
 * (`SLIPSTREAM_COMSKIP`; without it nothing here runs). The recording is only read: players shade
 * the breaks and offer to skip them (`@slipstream/domain` `breaks.ts`).
 *
 * Comskip guesses from black frames, silence, logos and captions, and one set of settings is
 * wrong now and then in its own way. So every recording is judged with two (`comskip/*.ini`):
 * decoded once, which takes minutes, and judged again from the measurements, which takes seconds.
 * What both call commercials is `sure`; players skip the whole break either way.
 *
 * One recording at a time, newest first, at the lowest CPU priority.
 */
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { and, asc, desc, eq, isNull } from "drizzle-orm";
import { Clock, Duration, Effect, Layer, Schedule, Stream } from "effect";
import { type CommercialBreak, RecordingId } from "@slipstream/domain";
import { spawnScoped } from "@slipstream/recorder";
import { ServerConfig } from "../config.ts";
import { Db } from "../db/client.ts";
import {
  recordingBreaks,
  recordingFiles,
  recordingFileSegments,
  recordings,
  segments,
} from "../db/schema.ts";
import { EventBus } from "../events.ts";
import { inside } from "../hls/segment-input.ts";
import { loadLookForBreaks } from "../settings/service.ts";

/** How often finished recordings are looked for. */
const INTERVAL = Duration.minutes(1);

/** A scan that takes longer hangs; a three hour recording takes a quarter of this. */
const SCAN_TIMEOUT = Duration.hours(1);

/** A stretch of the file, seconds. */
export interface Span {
  readonly start: number;
  readonly end: number;
}

/** The commercials in a Comskip `.edl` file: `start end 0` in seconds, one per line. */
export const parseEdl = (text: string): Array<Span> =>
  text.split("\n").flatMap((line) => {
    const [start, end] = line.trim().split(/\s+/u).map(Number);
    return start !== undefined && end !== undefined && end > start ? [{ start, end }] : [];
  });

/** Nearer than this to the start or end of the file a break is not believed, seconds. */
const EDGE = 10;

/** Shorter than this it is no break: a station's logo, a black pause; seconds. */
const SHORTEST = 25;

/** Longer than this the broad settings took programme for commercials; seconds. */
const LONGEST = 360;

const long = (span: Span) => span.end - span.start >= SHORTEST;

/** A break in the file, and the part of it both scans agree on. */
export interface FoundBreak extends Span {
  readonly sure?: Span;
}

/**
 * One list from both scans. The broad scan has the breaks' real length more often, so its ends
 * count. The part the strict scan also calls commercials is `sure`. A broad break too long to be
 * one shrinks to its sure parts, or a skip would cost programme. Whatever touches the start or
 * end of the recording is left out: there Comskip takes a programme's opening scene or credits
 * for commercials.
 */
export const combineBreaks = (
  broad: ReadonlyArray<Span>,
  strict: ReadonlyArray<Span>,
  length: number,
): Array<FoundBreak> => {
  const within = (span: Span) => span.start > EDGE && span.end < length - EDGE;
  const found = broad.flatMap((span): Array<FoundBreak> => {
    const agreed = strict
      .map((other) => ({
        start: Math.max(span.start, other.start),
        end: Math.min(span.end, other.end),
      }))
      .filter(long);
    if (span.end - span.start > LONGEST) return agreed.map((sure) => ({ ...sure, sure }));
    const [sure] = agreed.toSorted((a, b) => b.end - b.start - (a.end - a.start));
    return [sure === undefined ? span : { ...span, sure }];
  });
  const strictOnly = strict.filter(
    (span) => !broad.some((other) => other.start < span.end && span.start < other.end),
  );
  return [...found, ...strictOnly]
    .filter((span) => long(span) && within(span))
    .toSorted((a, b) => a.start - b.start);
};

/** One segment as the recording plays it. */
interface Played {
  readonly startMs: number;
  readonly durationMs: number;
}

/**
 * From a time in the recording's file to a position in its playback. The file's clock keeps the
 * gaps a lost signal left (`files.ts`); playback puts the segments right after each other.
 */
export const toPosition = (parts: ReadonlyArray<Played>, fileMs: number): number => {
  const from = parts[0]?.startMs ?? 0;
  let position = 0;
  for (const part of parts) {
    const into = from + fileMs - part.startMs;
    if (into < part.durationMs) return Math.round(position + Math.max(0, into));
    position += part.durationMs;
  }
  return Math.round(position);
};

/** How long the recording's file is on its own clock, seconds. */
const lengthOf = (parts: ReadonlyArray<Played>): number => {
  const last = parts.at(-1);
  return last === undefined
    ? 0
    : (last.startMs + last.durationMs - (parts[0]?.startMs ?? 0)) / 1000;
};

/** Runs Comskip on `input` with one settings file and reads the breaks it wrote. */
const comskip = (
  binary: string,
  into: string,
  settings: string,
  input: string,
  options: ReadonlyArray<string> = [],
) =>
  Effect.gen(function* () {
    const ini = join(import.meta.dirname, "../../comskip", settings);
    const running = yield* spawnScoped("nice", [
      "-n",
      "19",
      binary,
      `--ini=${ini}`,
      `--output=${into}`,
      ...options,
      input,
    ]).pipe(Effect.orDie);
    yield* Effect.all([Stream.runDrain(running.stdout), Stream.runDrain(running.stderr)], {
      concurrency: 2,
    });
    const { code } = yield* running.exit;
    // A Comskip that is missing or not executable is the server's fault, not the recording's:
    // nothing is stored, and it is tried again.
    if (code === 126 || code === 127) return yield* Effect.die(`Cannot run ${binary}`);
    // 0: found some; 1: found none.
    if (code !== 0 && code !== 1) return yield* Effect.fail(`Comskip ended with ${code}`);
    const edl = join(into, `${basename(input, extname(input))}.edl`);
    const text = yield* Effect.promise(() => readFile(edl, "utf8").catch(() => ""));
    yield* Effect.promise(() => rm(edl, { force: true }));
    return parseEdl(text);
  }).pipe(Effect.scoped);

const makeScanner = Effect.gen(function* () {
  const { read, write } = yield* Db;
  const config = yield* ServerConfig;
  const bus = yield* EventBus;

  /** Judges one file with both settings. */
  const scan = (binary: string, file: string, length: number) =>
    Effect.acquireUseRelease(
      Effect.promise(async () => {
        await mkdir(config.cacheDir, { recursive: true });
        return mkdtemp(join(config.cacheDir, "breaks-"));
      }),
      (into) =>
        Effect.gen(function* () {
          // The broad settings measure everything the strict ones look at.
          const broad = yield* comskip(binary, into, "broad.ini", file, ["--csvout"]);
          const measured = join(into, `${basename(file, extname(file))}.csv`);
          const strict = yield* comskip(binary, into, "strict.ini", measured);
          return combineBreaks(broad, strict, length);
        }),
      (into) => Effect.promise(() => rm(into, { recursive: true, force: true })),
    ).pipe(Effect.timeout(SCAN_TIMEOUT));

  /** The segments of a recording's file in the order they play. */
  const playedOf = (recordingId: string) =>
    read
      .select({ startMs: segments.startMs, durationMs: segments.durationMs })
      .from(recordingFileSegments)
      .innerJoin(
        segments,
        and(
          eq(segments.captureId, recordingFileSegments.captureId),
          eq(segments.sequence, recordingFileSegments.sequence),
        ),
      )
      .where(eq(recordingFileSegments.recordingId, recordingId))
      .orderBy(asc(recordingFileSegments.offset))
      .pipe(Effect.orDie);

  /** The newest recording with a file nobody looked at yet; none while looking is switched off. */
  const next = Effect.gen(function* () {
    if (!(yield* loadLookForBreaks(read))) return undefined;
    const rows = yield* read
      .select({ id: recordings.id, state: recordings.state, path: recordingFiles.path })
      .from(recordingFiles)
      .innerJoin(recordings, eq(recordings.id, recordingFiles.recordingId))
      .leftJoin(recordingBreaks, eq(recordingBreaks.recordingId, recordingFiles.recordingId))
      .where(isNull(recordingBreaks.recordingId))
      .orderBy(desc(recordings.start))
      .limit(1)
      .pipe(Effect.orDie);
    return rows[0];
  });

  /**
   * One pass: every recording not looked at yet. One that cannot be read is stored without
   * breaks, so it is not tried again every minute; a stop in between stores nothing.
   */
  const run = (binary: string) =>
    Effect.gen(function* () {
      for (let todo = yield* next; todo !== undefined; todo = yield* next) {
        const { id, state, path } = todo;
        const file = inside(config.recordingsDir, path);
        const parts = yield* playedOf(id);
        const spans =
          file === undefined
            ? []
            : yield* scan(binary, file, lengthOf(parts)).pipe(
                Effect.catch((error) =>
                  Effect.logWarning("Could not look for commercial breaks", error).pipe(
                    Effect.annotateLogs({ recording: id }),
                    Effect.as([]),
                  ),
                ),
              );
        const placed = (span: Span) => ({
          startMs: toPosition(parts, span.start * 1000),
          endMs: toPosition(parts, span.end * 1000),
        });
        const breaks = spans.map((span): CommercialBreak => ({
          ...placed(span),
          ...(span.sure === undefined ? {} : { sure: placed(span.sure) }),
        }));
        const createdAt = yield* Clock.currentTimeMillis;
        // It may have been deleted while it was scanned.
        const stored = yield* write
          .transaction((tx) =>
            Effect.gen(function* () {
              const [still] = yield* tx
                .select({ id: recordings.id })
                .from(recordings)
                .where(eq(recordings.id, id));
              if (still === undefined) return false;
              yield* tx.insert(recordingBreaks).values({ recordingId: id, breaks, createdAt });
              return true;
            }),
          )
          .pipe(Effect.orDie);
        if (!stored) continue;
        bus.publish({ _tag: "RecordingChanged", recordingId: RecordingId.make(id), state });
        yield* Effect.logInfo("Looked for commercial breaks").pipe(
          Effect.annotateLogs({ recording: id, breaks: breaks.length }),
        );
      }
    });

  return { run };
});

/** One pass with the Comskip at `binary`, now (tests). */
export const findBreaks = (binary: string) =>
  Effect.flatMap(makeScanner, (scanner) => scanner.run(binary));

/** Looks for breaks in the background for the server's lifetime, when Comskip is configured. */
export const BreakFinder = Layer.effectDiscard(
  Effect.gen(function* () {
    const { comskipPath } = yield* ServerConfig;
    if (comskipPath === undefined) return;
    const scanner = yield* makeScanner;
    yield* scanner.run(comskipPath).pipe(
      Effect.catchCause((cause) => Effect.logError("Looking for commercial breaks failed", cause)),
      Effect.repeat(Schedule.spaced(INTERVAL)),
      Effect.forkScoped,
    );
  }),
);
