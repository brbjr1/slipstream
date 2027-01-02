/**
 * Converts older recordings to a smaller format: MPEG-2, as antennas send it, becomes HEVC of
 * about half the size, its sound copied as it is. A source of the recording's channel says after
 * how many days (`convertAfterDays`).
 *
 * The converted file starts a keyframe where each segment of the original starts, so it splits
 * into the same segments: only their place in the file (`recording_file_segments`) changes, and
 * positions, breaks and playlists stay as they were. It replaces the original only once it is
 * complete: as many segments, as many pictures and as much sound, up to the same end.
 *
 * One recording at a time, while nothing records or is about to, and none that somebody played in
 * the last day: its session was decided for the original's format.
 */
import { mkdir, open, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { Clock, Context, Data, Duration, Effect, Layer, Schedule, Stream } from "effect";
import { RecordingId } from "@slipstream/domain";
import { FfmpegConfig, probe, spawnScoped } from "@slipstream/recorder";
import { ServerConfig } from "../config.ts";
import { Db } from "../db/client.ts";
import { storeStreamInfo } from "../db/codec.ts";
import {
  playbackSessions,
  recordingFiles,
  recordingFileSegments,
  recordings,
} from "../db/schema.ts";
import { EventBus } from "../events.ts";
import { loadLookForBreaks } from "../settings/service.ts";
import { inside } from "../hls/segment-input.ts";
import { Hardware } from "../system/hardware.ts";

/** How often recordings old enough are looked for. */
const INTERVAL = Duration.minutes(5);

/** Nothing starts when a recording is due sooner than this. */
const QUIET_MILLIS = 15 * 60_000;

/** A conversion that takes longer hangs; three hours of 1080i take half an hour. */
const TIMEOUT = Duration.hours(4);

/** A file that shrinks to more than this share of the original is not worth replacing it. */
const WORTH_IT = 0.9;

/** What converts the picture; `software` is for tests, it takes longer than the recording. */
export type ConvertWith = "nvenc" | "software";

/** The recording being converted right now, for "Right now" in the settings; kept in memory. */
export class Shrinking extends Context.Service<
  Shrinking,
  { now: { readonly recordingId: RecordingId; readonly encoder: ConvertWith } | undefined }
>()("@slipstream/server/Shrinking") {
  static readonly layer = Layer.sync(Shrinking, () => ({ now: undefined }));
}

/** Why a recording stays as it is. */
class NotConverted extends Data.TaggedError("NotConverted")<{ readonly reason: string }> {}

/** A packet of a file, as {@link packetArgs} lists it. */
export interface Packet {
  readonly stream: number;
  readonly video: boolean;
  readonly pts: number | undefined;
  readonly pos: number | undefined;
  readonly key: boolean;
}

const packetArgs = (file: string) => [
  "-v",
  "error",
  "-show_entries",
  "packet=codec_type,stream_index,pts_time,pos,flags",
  "-of",
  "csv=p=0",
  file,
];

const number = (text: string | undefined) => {
  const value = Number.parseFloat(text ?? "");
  return Number.isFinite(value) ? value : undefined;
};

/** One line of {@link packetArgs}' output: `video,0,1.500000,564,K__`. */
export const parsePacket = (line: string): Packet | undefined => {
  const [type, stream, pts, pos, flags] = line.split(",");
  if (type !== "video" && type !== "audio") return undefined;
  return {
    stream: Number(stream),
    video: type === "video",
    pts: number(pts),
    pos: number(pos),
    key: flags?.startsWith("K") === true,
  };
};

/** What a file holds: enough to compare a converted one with its original. */
export interface Contents {
  /** The time of the first keyframe in each segment, seconds. */
  readonly keys: ReadonlyArray<number | undefined>;
  readonly pictures: number;
  /** The packets of all sound tracks. */
  readonly sounds: number;
  /** The time of the last picture, seconds. */
  readonly end: number;
}

/** Reads packets in file order; `offsets` are where the segments start. */
export const contentsReader = (offsets: ReadonlyArray<number>) => {
  const keys: Array<number | undefined> = offsets.map(() => undefined);
  let [at, pictures, sounds, end] = [0, 0, 0, 0];
  return {
    add: (packet: Packet) => {
      if (!packet.video) {
        sounds += 1;
        return;
      }
      pictures += 1;
      if (packet.pts !== undefined) end = Math.max(end, packet.pts);
      if (packet.pos === undefined) return;
      while ((offsets[at + 1] ?? Infinity) <= packet.pos) at += 1;
      if (packet.key) keys[at] ??= packet.pts;
    },
    contents: (): Contents => ({ keys, pictures, sounds, end }),
  };
};

/** Why `converted` may not replace `original`; `undefined` when it may. */
export const missing = (
  original: Contents,
  converted: Contents,
  interlaced: boolean,
): string | undefined => {
  const pictures = original.pictures * (interlaced ? 2 : 1);
  if (converted.pictures < pictures * 0.99) {
    return `${converted.pictures} of ${pictures} pictures`;
  }
  if (converted.sounds < original.sounds * 0.999 - 2) {
    return `${converted.sounds} of ${original.sounds} packets of sound`;
  }
  if (Math.abs(converted.end - original.end) > 1) {
    return `it ends at ${converted.end} s instead of ${original.end} s`;
  }
  const off = original.keys.findIndex((key, index) => {
    const own = converted.keys[index];
    return key === undefined || own === undefined || Math.abs(own - key) > 0.1;
  });
  return off === -1 ? undefined : `segment ${off} does not start with a keyframe at its time`;
};

/** Just before a picture's time, so rounding never moves a keyframe to the picture after it. */
const KEY_EARLY_SECONDS = 0.004;

/** ffmpeg cuts at the first keyframe from a time on; the one meant is the only one near it. */
const CUT_EARLY_SECONDS = 0.1;

/**
 * The ffmpeg arguments that convert `input` into one file per segment in the working directory.
 * `keys`: when each segment starts, seconds. Interlaced pictures become twice as
 * many whole ones, so movement stays as smooth as it was sent.
 */
export const convertArgs = (
  input: string,
  keys: ReadonlyArray<number>,
  options: { readonly encoder: ConvertWith; readonly interlaced: boolean },
): Array<string> => {
  const card = options.encoder === "nvenc";
  const [start = 0, ...cuts] = keys;
  const times = (early: number) => cuts.map((cut) => (cut - early).toFixed(4)).join(",");
  return [
    "-hide_banner",
    "-nostdin",
    "-loglevel",
    "error",
    ...(card ? ["-hwaccel", "cuda", "-hwaccel_output_format", "cuda"] : []),
    "-copyts",
    "-i",
    input,
    "-map",
    "0:v:0",
    "-map",
    "0:a?",
    "-c",
    "copy",
    ...(options.interlaced ? ["-vf", `bwdif${card ? "_cuda" : ""}=mode=send_field:deint=all`] : []),
    ...(card
      ? [
          "-c:v",
          "hevc_nvenc",
          "-preset",
          "p5",
          "-tune",
          "hq",
          "-rc",
          "vbr",
          "-b:v",
          "3500k",
          "-maxrate",
          "12M",
          "-bufsize",
          "24M",
          "-spatial-aq",
          "1",
          "-temporal-aq",
          "1",
          "-rc-lookahead",
          "32",
          "-forced-idr",
          "1",
        ]
      : ["-c:v", "libx265", "-preset", "ultrafast", "-x265-params", "log-level=error"]),
    "-g",
    "600",
    "-fps_mode",
    "passthrough",
    "-enc_time_base:v",
    "1:90000",
    ...(cuts.length === 0 ? [] : ["-force_key_frames", times(KEY_EARLY_SECONDS)]),
    "-f",
    "segment",
    "-segment_format",
    "mpegts",
    // These count from the first picture, the keyframes' times above from zero.
    ...(cuts.length === 0
      ? ["-segment_time", "999999"]
      : ["-segment_times", times(start + CUT_EARLY_SECONDS)]),
    "-muxdelay",
    "0",
    "-muxpreload",
    "0",
    "%06d.ts",
  ];
};

/** The name a converted file has beside its original until it is indexed. */
const convertingOf = (target: string) => `${target}.converting`;

/** Whether somebody played a recording in the last day (sessions unused for longer end). */
const played = (recordingId: string | typeof recordings.id) =>
  sql`EXISTS (SELECT 1 FROM ${playbackSessions} WHERE json_extract(${playbackSessions.request}, '$.source.recordingId') = ${recordingId})`;

const makeConverter = Effect.gen(function* () {
  const { read, write } = yield* Db;
  const config = yield* ServerConfig;
  const { ffmpeg, ffprobe } = yield* FfmpegConfig;
  const bus = yield* EventBus;
  const shrinking = yield* Shrinking;
  const root = config.recordingsDir;
  const workDir = join(config.cacheDir, "converting");
  /** Those that could not be converted, not tried again until the server restarts. */
  const failed = new Set<string>();

  /** Whether something records or is about to. */
  const busy = (now: number) =>
    read
      .select({ id: recordings.id })
      .from(recordings)
      .where(
        sql`${recordings.state} = 'recording' OR (${recordings.state} = 'scheduled' AND ${recordings.start} - ${recordings.paddingBeforeMinutes} * 60000 < ${now + QUIET_MILLIS})`,
      )
      .limit(1)
      .pipe(
        Effect.map((rows) => rows.length > 0),
        Effect.orDie,
      );

  /** The finished recordings to convert, newest first. */
  const waiting = (now: number) =>
    Effect.flatMap(loadLookForBreaks(read), (looking) =>
      read
        .select({
          id: recordings.id,
          state: recordings.state,
          path: recordingFiles.path,
          bytes: recordingFiles.bytes,
          interlaced:
            sql`(SELECT json_extract(c.stream_info, '$.video.interlaced') FROM recording_file_segments p JOIN captures c ON c.id = p.capture_id WHERE p.recording_id = ${recordings.id} LIMIT 1)`.mapWith(
              Boolean,
            ),
        })
        .from(recordingFiles)
        .innerJoin(recordings, eq(recordings.id, recordingFiles.recordingId))
        .where(
          and(
            isNull(recordingFiles.streamInfo),
            isNull(recordings.hiddenAt),
            sql`${recordings.state} IN ('completed', 'incomplete')`,
            sql`EXISTS (SELECT 1 FROM channel_streams cs JOIN source_streams ss ON ss.id = cs.source_stream_id JOIN sources s ON s.id = ss.source_id WHERE cs.channel_id = ${recordings.channelId} AND ${recordings.end} < ${now} - s.convert_after_days * 86400000)`,
            sql`(SELECT json_extract(c.stream_info, '$.video.codec') FROM recording_file_segments p JOIN captures c ON c.id = p.capture_id WHERE p.recording_id = ${recordings.id} LIMIT 1) = 'mpeg2video'`,
            // Every segment plays from the file, and its breaks were looked for in the original.
            sql`NOT EXISTS (SELECT 1 FROM recording_file_segments p JOIN segments s ON s.capture_id = p.capture_id AND s.sequence = p.sequence WHERE p.recording_id = ${recordings.id} AND s.evicted = 0)`,
            config.comskipPath === undefined || !looking
              ? undefined
              : sql`EXISTS (SELECT 1 FROM recording_breaks b WHERE b.recording_id = ${recordings.id})`,
            sql`NOT ${played(recordings.id)}`,
          ),
        )
        .orderBy(sql`${recordings.start} DESC`)
        .pipe(Effect.orDie),
    );

  /** Reads through a file whose segments start at `offsets`. */
  const contentsOf = (file: string, offsets: ReadonlyArray<number>) =>
    Effect.scoped(
      Effect.gen(function* () {
        const reader = contentsReader(offsets);
        const running = yield* spawnScoped(ffprobe, packetArgs(file));
        yield* Effect.all(
          [
            Stream.runForEach(running.stdout, (line) =>
              Effect.sync(() => {
                const packet = parsePacket(line);
                if (packet !== undefined) reader.add(packet);
              }),
            ),
            Stream.runDrain(running.stderr),
          ],
          { concurrency: 2 },
        );
        const { code } = yield* running.exit;
        if (code !== 0) return yield* new NotConverted({ reason: `ffprobe ended with ${code}` });
        return reader.contents();
      }),
    );

  const runFfmpeg = (args: ReadonlyArray<string>) =>
    Effect.scoped(
      Effect.gen(function* () {
        const running = yield* spawnScoped("nice", ["-n", "19", ffmpeg, ...args], { cwd: workDir });
        const [, said] = yield* Effect.all(
          [
            Stream.runDrain(running.stdout),
            Stream.runFold(
              running.stderr,
              () => "",
              (all, line) => `${all}\n${line}`.slice(-1000),
            ),
          ],
          { concurrency: 2 },
        );
        const { code } = yield* running.exit;
        if (code !== 0)
          return yield* new NotConverted({ reason: `ffmpeg ended with ${code}${said}` });
      }),
    );

  /** Joins ffmpeg's files into `into`; the size of each. */
  const joinParts = async (into: string): Promise<Array<number>> => {
    const names = (await readdir(workDir)).toSorted();
    const sizes: Array<number> = [];
    const handle = await open(into, "w");
    try {
      for (const name of names) {
        const data = await readFile(join(workDir, name));
        await handle.write(data);
        sizes.push(data.length);
      }
      await handle.sync();
    } finally {
      await handle.close();
    }
    return sizes;
  };

  const convertOne = (
    todo: Effect.Success<ReturnType<typeof waiting>>[number],
    encoder: ConvertWith,
  ) =>
    Effect.gen(function* () {
      const { id, interlaced } = todo;
      const target = inside(root, todo.path);
      if (target === undefined) return yield* new NotConverted({ reason: "no file" });
      const placed = yield* read
        .select()
        .from(recordingFileSegments)
        .where(eq(recordingFileSegments.recordingId, id))
        .orderBy(asc(recordingFileSegments.offset))
        .pipe(Effect.orDie);
      const original = yield* contentsOf(
        target,
        placed.map((part) => part.offset),
      );
      const keys = original.keys.flatMap((key) => (key === undefined ? [] : [key]));
      if (keys.length !== placed.length) {
        return yield* new NotConverted({ reason: "a segment without a keyframe" });
      }
      yield* runFfmpeg(convertArgs(target, keys, { encoder, interlaced }));
      const converting = convertingOf(target);
      const sizes = yield* Effect.tryPromise(() => joinParts(converting));
      if (sizes.length !== placed.length) {
        return yield* new NotConverted({
          reason: `${sizes.length} segments instead of ${placed.length}`,
        });
      }
      const bytes = sizes.reduce((sum, size) => sum + size, 0);
      if (bytes > todo.bytes * WORTH_IT) return yield* new NotConverted({ reason: "no smaller" });
      let offset = 0;
      const moved = placed.map((part, index) => {
        const own = { ...part, offset, bytes: sizes[index] ?? 0 };
        offset += own.bytes;
        return own;
      });
      const converted = yield* contentsOf(
        converting,
        moved.map((part) => part.offset),
      );
      const reason = missing(original, converted, interlaced);
      if (reason !== undefined) return yield* new NotConverted({ reason });
      const info = yield* probe({ url: converting });
      const swapped = yield* write
        .transaction((tx) =>
          Effect.gen(function* () {
            // It may have been deleted, or somebody may have started watching it.
            const [still] = yield* tx
              .select({ id: recordings.id })
              .from(recordings)
              .where(and(eq(recordings.id, id), sql`NOT ${played(id)}`));
            if (still === undefined) return false;
            yield* tx
              .update(recordingFiles)
              .set({ bytes, streamInfo: storeStreamInfo(info) })
              .where(eq(recordingFiles.recordingId, id));
            for (const part of moved) {
              yield* tx
                .update(recordingFileSegments)
                .set({ offset: part.offset, bytes: part.bytes })
                .where(
                  and(
                    eq(recordingFileSegments.recordingId, id),
                    eq(recordingFileSegments.captureId, part.captureId),
                    eq(recordingFileSegments.sequence, part.sequence),
                  ),
                );
            }
            return true;
          }),
        )
        .pipe(Effect.orDie);
      if (!swapped) {
        failed.delete(id);
        return;
      }
      // Indexed first: `repair` finishes a rename that a stop kept from happening.
      yield* settle(todo.path);
      bus.publish({
        _tag: "RecordingChanged",
        recordingId: RecordingId.make(id),
        state: todo.state,
      });
      yield* Effect.logInfo("Converted a recording").pipe(
        Effect.annotateLogs({ recording: id, path: todo.path, from: todo.bytes, to: bytes }),
      );
    });

  const emptyWorkDir = Effect.promise(async () => {
    await rm(workDir, { recursive: true, force: true });
    await mkdir(workDir, { recursive: true });
  });

  /**
   * What becomes of the file converted beside the one at `path`: indexed already (its size is the
   * stored one) it gets the original's name, else it is deleted.
   */
  const settle = (path: string) =>
    Effect.gen(function* () {
      const target = inside(root, path);
      if (target === undefined) return;
      const converting = convertingOf(target);
      const size = yield* Effect.promise(() =>
        stat(converting).then(
          (info) => info.size,
          () => undefined,
        ),
      );
      if (size === undefined) return;
      const [row] = yield* read
        .select({ bytes: recordingFiles.bytes })
        .from(recordingFiles)
        .where(eq(recordingFiles.path, path))
        .pipe(Effect.orDie);
      yield* Effect.promise(() =>
        row?.bytes === size ? rename(converting, target) : rm(converting, { force: true }),
      );
    });

  /** Finishes or undoes what a stop interrupted. */
  const repair = Effect.gen(function* () {
    const rows = yield* read
      .select({ path: recordingFiles.path })
      .from(recordingFiles)
      .pipe(Effect.orDie);
    for (const row of rows) yield* settle(row.path);
  });

  /** One pass: every recording old enough, for as long as nothing records. */
  const run = (encoder: ConvertWith) =>
    Effect.gen(function* () {
      for (;;) {
        const now = yield* Clock.currentTimeMillis;
        if (yield* busy(now)) return;
        const todo = (yield* waiting(now)).find((row) => !failed.has(row.id));
        if (todo === undefined) return;
        // Tried once: a success is no longer `waiting`, anything else waits for a restart.
        failed.add(todo.id);
        yield* emptyWorkDir;
        shrinking.now = { recordingId: RecordingId.make(todo.id), encoder };
        yield* convertOne(todo, encoder).pipe(
          Effect.timeout(TIMEOUT),
          Effect.catchCause((cause) =>
            Effect.logWarning("Kept a recording as it is", cause).pipe(
              Effect.annotateLogs({ recording: todo.id, path: todo.path }),
            ),
          ),
          Effect.ensuring(
            Effect.sync(() => {
              shrinking.now = undefined;
            }),
          ),
          Effect.ensuring(
            Effect.andThen(
              settle(todo.path),
              Effect.promise(() => rm(workDir, { recursive: true, force: true })),
            ),
          ),
        );
      }
    });

  return { repair, run };
});

/** One pass now (tests): repair, then convert. */
export const convertRecordings = (encoder: ConvertWith) =>
  Effect.flatMap(makeConverter, (converter) =>
    Effect.andThen(converter.repair, converter.run(encoder)),
  );

/** Converts in the background for the server's lifetime, when it has an NVIDIA card. */
export const RecordingConverter = Layer.effectDiscard(
  Effect.gen(function* () {
    const converter = yield* makeConverter;
    const hardware = yield* Hardware;
    const pass = Effect.gen(function* () {
      const caps = yield* hardware.caps;
      const card = caps?.encoders.find((found) => found.encoder === "nvenc");
      if (card?.codecs.includes("hevc") === true) yield* converter.run("nvenc");
    }).pipe(Effect.catchCause((cause) => Effect.logError("Converting recordings failed", cause)));
    yield* converter.repair.pipe(
      Effect.andThen(pass.pipe(Effect.repeat(Schedule.spaced(INTERVAL)))),
      Effect.forkScoped,
    );
  }),
);
