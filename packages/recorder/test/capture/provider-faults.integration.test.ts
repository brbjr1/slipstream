/**
 * Real ffmpeg against a provider that serves parts of one broadcast, a part per connection, with
 * the broadcast's own clock: it breaks off, sends old video again, and repeats one moment.
 */
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Stream } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Capture, reconnectSchedule } from "../../src/capture/capture.ts";
import { testSourceArgs } from "../../src/capture/ffmpeg.ts";
import type { CaptureEvent, Segment } from "../../src/capture/model.ts";
import { newStreamMemory, type StreamMemory } from "../../src/capture/resent.ts";

const run = (program: string, args: ReadonlyArray<string>) =>
  spawnSync(program, args, { maxBuffer: 2 ** 26 });
const hasFfmpeg = run("ffmpeg", ["-version"]).status === 0;

const SECONDS = 24;
let dir: string;
/** The broadcast, and another one that runs on the same clock. */
let broadcast: Buffer;
let other: Buffer;

beforeAll(async () => {
  if (!hasFfmpeg) return;
  dir = await mkdtemp(join(tmpdir(), "slipstream-provider-test-"));
  const make = async (name: string, picture: string) => {
    const file = join(dir, name);
    const args = testSourceArgs({ durationSeconds: SECONDS }).map((arg) =>
      arg.replace("testsrc2", picture),
    );
    const coded = ["-c:v", "libx264", "-preset", "veryfast", "-b:v", "1M", "-c:a", "aac"];
    const made = run("ffmpeg", [...args, ...coded, "-output_ts_offset", "12700", file]);
    if (made.status !== 0) throw new Error(made.stderr.toString());
    return readFile(file);
  };
  broadcast = await make("broadcast.ts", "testsrc2");
  other = await make("other.ts", "testsrc");
});

afterAll(() => (hasFfmpeg ? rm(dir, { recursive: true, force: true }) : undefined));

interface Part {
  /** Seconds of the broadcast, one stretch after the other. */
  readonly send: ReadonlyArray<readonly [from: number, to: number]>;
  readonly of?: () => Buffer;
  /** Then the last stretch comes again and again, and the connection stays open. */
  readonly stuck?: boolean;
}

/** Serves `parts`, one per connection, then refuses. */
const provider = (parts: ReadonlyArray<Part>) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      let asked = 0;
      const server = createServer((_, response) => {
        const part = parts[asked];
        asked += 1;
        if (part === undefined) {
          response.writeHead(404).end();
          return;
        }
        const data = part.of?.() ?? broadcast;
        const at = (sec: number) => Math.floor(((sec / SECONDS) * data.length) / 188) * 188;
        response.writeHead(200, { "content-type": "video/mp2t" });
        const stretches = part.send.map(([from, to]) => data.subarray(at(from), at(to)));
        if (part.stuck !== true) {
          response.write(Buffer.concat(stretches), () => response.destroy());
          return;
        }
        response.write(stretches[0]);
        const again = setInterval(() => response.write(Buffer.concat(stretches)), 200);
        response.on("close", () => clearInterval(again));
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/live.ts` };
    }),
    ({ server }) =>
      Effect.sync(() => {
        server.closeAllConnections();
        server.close();
      }),
  );

/** Captures until the provider has nothing more; what it told, and the segments' directory. */
const capture = (url: string, captureId: string, memory?: StreamMemory) =>
  Effect.gen(function* () {
    const events: Array<CaptureEvent> = [];
    const directory = join(dir, captureId);
    yield* (yield* Capture)
      .run({
        captureId,
        directory,
        url,
        segmentSeconds: 2,
        pollIntervalMs: 50,
        reconnect: reconnectSchedule({ baseMs: 50, maxMs: 50, maxRetries: 4 }),
        ...(memory === undefined ? {} : { memory }),
      })
      .pipe(
        Stream.runForEach((event) => Effect.sync(() => events.push(event))),
        Effect.ignore,
        Effect.timeout("40 seconds"),
      );
    const segments = events.flatMap((e) => (e._tag === "SegmentAdded" ? [e.segment] : []));
    return { events, files: segments.map((s) => join(directory, s.path)), segments };
  });

/** The pictures of a file, in order, as hashes. */
const pictures = (file: string) =>
  run("ffprobe", [
    "-v",
    "error",
    "-select_streams",
    "v",
    "-show_data_hash",
    "MD5",
    "-show_entries",
    "packet=data_hash",
    "-of",
    "csv=p=0",
    file,
  ])
    .stdout.toString()
    .split("\n")
    .map((line) => line.replace(/,$/, ""))
    .filter((line) => line !== "");

const live = <A, E>(effect: Effect.Effect<A, E, Capture | import("effect").Scope.Scope>) =>
  Effect.runPromise(effect.pipe(Effect.scoped, Effect.provide(Capture.layer)));

/** How often each stored picture comes, and which of the broadcast between first and last miss. */
const compare = async (files: ReadonlyArray<string>) => {
  const whole = join(dir, "whole.ts");
  await writeFile(whole, broadcast);
  const all = pictures(whole);
  const stored = files.flatMap(pictures);
  const counts = new Map<string, number>();
  for (const picture of stored) counts.set(picture, (counts.get(picture) ?? 0) + 1);
  const span = all.slice(all.indexOf(stored[0]!), all.indexOf(stored.at(-1)!) + 1);
  return {
    pictures: span.length,
    missing: span.filter((picture) => !counts.has(picture)).length,
    repeated: stored.length - counts.size,
  };
};

const gaps = (segments: ReadonlyArray<Segment>) =>
  segments.slice(1).map((segment, index) => {
    const before = segments[index]!;
    return segment.startMs - (before.startMs + before.durationMs);
  });

describe.skipIf(!hasFfmpeg)(
  "a provider that misbehaves",
  () => {
    it("stores what it sends again only once", () =>
      live(
        Effect.gen(function* () {
          const { url } = yield* provider([
            { send: [[0, 12.5]] },
            { send: [[4, 17.5]] },
            { send: [[8, 24]] },
          ]);
          const { files, segments, events } = yield* capture(url, "resent");
          const found = yield* Effect.promise(() => compare(files));
          expect(found.pictures).toBeGreaterThan(22 * 25);
          // A break loses the picture it falls in; each seam starts at the key frame before it.
          expect(found.missing).toBeLessThanOrEqual(4);
          expect(found.repeated).toBeLessThanOrEqual(2 * 25);
          // What came again filled the time without a stream.
          expect(Math.max(...gaps(segments))).toBeLessThanOrEqual(0);
          const runs = events.flatMap((e) => (e._tag === "RunEnded" ? [e.run] : []));
          expect(runs.slice(0, 3).every((ended) => ended.segments > 0)).toBe(true);
        }),
      ));

    it("recognises it in the next capture of the stream too", () =>
      live(
        Effect.gen(function* () {
          const memory = newStreamMemory();
          const before = yield* provider([{ send: [[0, 12.5]] }]);
          const first = yield* capture(before.url, "before", memory);
          const after = yield* provider([{ send: [[4, 20]] }]);
          const second = yield* capture(after.url, "after", memory);
          const found = yield* Effect.promise(() => compare([...first.files, ...second.files]));
          expect(found.missing).toBeLessThanOrEqual(2);
          expect(found.repeated).toBeLessThanOrEqual(25);
        }),
      ));

    // What was received must be stored, whatever the clock did before the line dropped.
    for (const [what, parts] of [
      [
        "the provider jumped back before the drop",
        [
          [
            [0, 12],
            [6, 10.5],
          ],
          [[8, 24]],
        ],
      ],
      ["a hole is filled later", [[[0, 8.5]], [[14, 17.5]], [[5, 24]]]],
    ] as const) {
      it(`loses nothing when ${what}`, () =>
        live(
          Effect.gen(function* () {
            const { url } = yield* provider(parts.map((send) => ({ send })));
            const { files } = yield* capture(url, `kept-${parts.length}`);
            const found = yield* Effect.promise(() => compare(files));
            expect(found.pictures).toBeGreaterThan(22 * 25);
            expect(found.missing).toBeLessThanOrEqual(4);
          }),
        ));
    }

    it("keeps new video of a source that starts its clock over", () =>
      live(
        Effect.gen(function* () {
          const { url } = yield* provider([
            { send: [[0, 12.5]] },
            { send: [[0, 12.5]], of: () => other },
          ]);
          const { files } = yield* capture(url, "restarted");
          expect(files.flatMap(pictures).length).toBeGreaterThan(24 * 25);
        }),
      ));

    it("starts again when the clock jumps back and forth", () =>
      live(
        Effect.gen(function* () {
          const { url } = yield* provider([
            {
              send: [
                [0, 2],
                [18, 18.5],
              ],
              stuck: true,
            },
            { send: [[20, 24]] },
          ]);
          const started = Date.now();
          const { events } = yield* capture(url, "stuck");
          const [stuck] = events.flatMap((e) => (e._tag === "RunEnded" ? [e.run] : []));
          expect(stuck?.lastError).toContain("clock");
          // Long before the 20 seconds after which a silent stream is given up.
          expect(Date.now() - started).toBeLessThan(15_000);
        }),
      ));
  },
  60_000,
);
