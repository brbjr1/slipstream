/**
 * An older MPEG-2 recording becomes HEVC in the same segments at the same times and plays from
 * its new file, while a recording that shares a segment with it keeps playing the original.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { DateTime, Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { storeStreamInfo } from "../src/db/codec.ts";
import {
  captures,
  channelStreams,
  playbackSessions,
  recordingFiles,
  recordingFileSegments,
  recordings,
  segments,
  sources,
  sourceStreams,
} from "../src/db/schema.ts";
import { type Contents, missing, parsePacket } from "../src/recordings/convert.ts";
import { Browser, startTestServer, type TestServer } from "./harness.ts";
import { fetchMedia, testSettings } from "./support.ts";

const DAY = 86_400_000;
const ffmpeg = testSettings("").ffmpegPath;
const ffprobe = ffmpeg.replace(/ffmpeg$/u, "ffprobe");
const hasFfmpeg = spawnSync(ffmpeg, ["-version"]).status === 0;

describe("what a converted file must hold", () => {
  const original: Contents = { keys: [0, 6], pictures: 300, sounds: 400, end: 10 };
  const converted: Contents = { keys: [0, 6.02], pictures: 600, sounds: 400, end: 10.02 };

  it("reads packets as ffprobe lists them", () => {
    expect(parsePacket("video,0,1.500000,564,K__")).toEqual({
      stream: 0,
      video: true,
      pts: 1.5,
      pos: 564,
      key: true,
    });
    expect(parsePacket("audio,1,N/A,N/A,K__")).toMatchObject({ video: false, pts: undefined });
    expect(parsePacket("")).toBeUndefined();
  });

  it("refuses one that lost pictures, sound, its end or a segment's start", () => {
    expect(missing(original, converted, true)).toBeUndefined();
    expect(missing(original, { ...converted, pictures: 500 }, true)).toContain("pictures");
    expect(missing(original, { ...converted, sounds: 390 }, true)).toContain("sound");
    expect(missing(original, { ...converted, end: 5 }, true)).toContain("ends");
    expect(missing(original, { ...converted, keys: [0, 7] }, true)).toContain("segment 1");
    expect(missing(original, { ...converted, keys: [0, undefined] }, true)).toContain("segment 1");
  });
});

describe.skipIf(!hasFfmpeg)("converting recordings", () => {
  let server: TestServer;
  let admin: Browser;
  let channelId: string;
  /** Holds segments 0 to 2; the other one 2 and 3. */
  let first: string;
  let second: string;
  let durations: Array<number>;
  const from = Date.now() - 5 * DAY;

  const recordingOver = async (title: string, start: number, end: number) => {
    const created = await admin.request("POST", "/api/recordings", {
      _tag: "Manual",
      channelId,
      range: {
        start: new Date(Date.now() - 60_000).toISOString(),
        end: new Date(Date.now() + 3_600_000).toISOString(),
      },
      title,
    });
    const { id } = created.json as { id: string };
    await server.run(
      server.db.write
        .update(recordings)
        .set({
          state: "completed",
          start,
          end,
          paddingBeforeMinutes: 0,
          paddingAfterMinutes: 0,
        })
        .where(eq(recordings.id, id)),
    );
    return id;
  };

  const play = async (recordingId: string) => {
    const session = await admin.request("POST", "/api/playback/sessions", {
      source: { _tag: "Recording", recordingId },
      capabilities: {
        video: [
          { codec: "mpeg2video", profiles: ["main"], maxWidth: 1920, maxHeight: 1080 },
          { codec: "hevc", profiles: ["main"], maxWidth: 1920, maxHeight: 1080 },
        ],
        audio: ["mp2"],
        audioPassthrough: [],
        hdr: false,
        canDeinterlace: true,
      },
      quality: { _tag: "Original" },
    });
    expect(session.status).toBe(200);
    return fetchMedia((session.json as { playlistUrl: string }).playlistUrl, server.url);
  };
  const file = async (recordingId: string) => {
    const [row] = await server.run(
      server.db.read
        .select()
        .from(recordingFiles)
        .where(eq(recordingFiles.recordingId, recordingId)),
    );
    if (row === undefined) throw new Error("no file");
    return { ...row, full: join(server.root, "recordings", row.path) };
  };
  const placed = (recordingId: string) =>
    server.run(
      server.db.read
        .select()
        .from(recordingFileSegments)
        .where(eq(recordingFileSegments.recordingId, recordingId))
        .orderBy(recordingFileSegments.sequence),
    );
  const codecOf = (bytes: Buffer) => {
    const path = join(server.root, "piece.ts");
    writeFileSync(path, bytes);
    return /hevc|mpeg2video/u.exec(
      execFileSync(ffprobe, [
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=codec_name",
        "-of",
        "csv=p=0",
        path,
      ]).toString(),
    )?.[0];
  };

  beforeAll(async () => {
    server = await startTestServer();
    admin = new Browser(server.url);
    await admin.request("POST", "/api/auth/setup", {
      username: "admin",
      displayName: "Admin",
      password: "correct horse battery staple",
    });
    const channel = await admin.request("POST", "/api/channels", {
      name: "Sport",
      favourite: false,
      hidden: false,
    });
    channelId = (channel.json as { id: string }).id;
    const directory = join(server.root, "cache", "captures", "capture-1");
    mkdirSync(directory, { recursive: true });
    execFileSync(
      ffmpeg,
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=s=320x240:r=50:d=16,interlace",
        "-f",
        "lavfi",
        "-i",
        "sine=d=16",
        "-c:v",
        "mpeg2video",
        "-flags",
        "+ildct+ilme",
        "-bf",
        "2",
        "-g",
        "15",
        "-b:v",
        "8M",
        "-minrate",
        "8M",
        "-maxrate",
        "8M",
        "-bufsize",
        "2M",
        "-c:a",
        "mp2",
        "-f",
        "segment",
        "-segment_time",
        "4",
        "-segment_format",
        "mpegts",
        "-segment_list",
        "list.csv",
        "%d.ts",
      ],
      { cwd: directory },
    );
    const times = readFileSync(join(directory, "list.csv"), "utf8")
      .trim()
      .split("\n")
      .map((line) => line.split(",").slice(1).map(Number));
    durations = times.map(([start = 0, end = 0], index) =>
      Math.round(((times[index + 1]?.[0] ?? end) - start) * 1000),
    );
    const starts = durations.map((_, index) =>
      durations.slice(0, index).reduce((sum, duration) => sum + duration, from),
    );
    await server.run(
      Effect.gen(function* () {
        const { write } = server.db;
        yield* write.insert(sources).values({
          id: "antenna",
          name: "Antenna",
          config: "",
          refreshIntervalMinutes: 0,
          headers: {},
          guideCleanup: { removeDuplicates: true, rewrites: [] },
          enabled: false,
          health: "unknown",
        });
        yield* write.insert(sourceStreams).values({
          id: "stream-1",
          sourceId: "antenna",
          upstreamId: "1",
          name: "Sport",
          url: "http://example.test/1",
          lastSeenAt: 0,
        });
        yield* write
          .insert(channelStreams)
          .values({ id: "cs-1", channelId, sourceStreamId: "stream-1", priority: 1 });
        yield* write.insert(captures).values({
          id: "capture-1",
          channelId,
          sourceStreamId: "stream-1",
          streamInfo: storeStreamInfo({
            container: "mpegts",
            video: { codec: "mpeg2video", width: 320, height: 240, fps: 25, interlaced: true },
            audio: [{ codec: "mp2", channels: 1 }],
            probedAt: DateTime.makeUnsafe(0),
          }),
          startedAt: from,
          endedAt: from + 16_000,
          state: "stopped",
          stats: { bytes: 0, segments: 4, reconnects: 0 },
          directory,
        });
        yield* write.insert(segments).values(
          durations.map((durationMs, sequence) => ({
            captureId: "capture-1",
            sequence,
            runId: "run-1",
            startMs: starts[sequence] ?? 0,
            durationMs,
            bytes: statSync(join(directory, `${sequence}.ts`)).size,
            path: `${sequence}.ts`,
          })),
        );
      }),
    );
    first = await recordingOver("First", from, (starts[3] ?? 0) - 100);
    second = await recordingOver("Second", (starts[2] ?? 0) + 100, from + 15_900);
    await server.writeRecordingFiles();
  });

  afterAll(async () => {
    await server?.close();
  });

  const setDays = (days: number | null) =>
    server.run(server.db.write.update(sources).set({ convertAfterDays: days }));

  it("leaves recordings alone that are too new, still in the cache, or played lately", async () => {
    await server.convertRecordings();
    await setDays(9);
    await server.run(server.db.write.update(segments).set({ evicted: true }));
    await server.convertRecordings();
    await setDays(3);
    await server.run(server.db.write.update(segments).set({ evicted: false }));
    await server.convertRecordings();
    await server.run(server.db.write.update(segments).set({ evicted: true }));
    await play(first);
    await play(second);
    await server.convertRecordings();
    expect((await file(first)).streamInfo).toBeNull();
    expect((await file(second)).streamInfo).toBeNull();
  });

  const shrinking = async () =>
    ((await admin.request("GET", "/api/streams/conversions")).json as { shrinking?: unknown })
      .shrinking;

  it("replaces a recording's file and keeps its segments and their times", async () => {
    const before = await file(first);
    const partsBefore = await placed(first);
    await server.run(server.db.write.delete(playbackSessions));
    await play(second);
    expect(await shrinking()).toBeUndefined();
    const converting = server.convertRecordings();
    await expect
      .poll(shrinking, { timeout: 10_000, interval: 20 })
      .toEqual({ recordingId: first, encoder: "software" });
    await converting;
    expect(await shrinking()).toBeUndefined();
    const after = await file(first);
    const parts = await placed(first);
    expect(after.streamInfo).toMatchObject({
      video: { codec: "hevc", interlaced: false },
      audio: [{ codec: "mp2" }],
    });
    expect(after.path).toBe(before.path);
    expect(after.bytes).toBeLessThan(before.bytes);
    expect(statSync(after.full).size).toBe(after.bytes);
    expect(parts.map((part) => part.sequence)).toEqual(partsBefore.map((part) => part.sequence));
    expect(existsSync(`${after.full}.converting`)).toBe(false);
    expect(readdirSync(join(server.root, "cache"))).not.toContain("converting");
    const frames = execFileSync(ffprobe, [
      "-v",
      "error",
      "-select_streams",
      "v:0",
      "-count_packets",
      "-show_entries",
      "stream=nb_read_packets",
      "-of",
      "csv=p=0",
      after.full,
    ]).toString();
    const seconds = durations.slice(0, 3).reduce((sum, ms) => sum + ms / 1000, 0);
    expect(Math.abs(Number.parseInt(frames, 10) - seconds * 50)).toBeLessThanOrEqual(6);
  });

  const segment = async (recordingId: string, index: number) => {
    const { body, url } = await play(recordingId);
    const answer = await fetch(
      new URL(body.split("\n").filter((line) => line.includes("/seg/"))[index] ?? "", url),
    );
    return Buffer.from(await answer.arrayBuffer());
  };

  it("plays each recording from its own file, also the segment both have", async () => {
    expect(codecOf(await segment(first, 0))).toBe("hevc");
    expect(codecOf(await segment(first, 2))).toBe("hevc");
    expect(codecOf(await segment(second, 0))).toBe("mpeg2video");
  });

  it("converts nothing twice", async () => {
    const { createdAt, bytes } = await file(first);
    await server.convertRecordings();
    expect(await file(first)).toMatchObject({ createdAt, bytes });
  });
});
