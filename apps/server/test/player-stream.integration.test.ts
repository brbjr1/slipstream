/**
 * What another player gets from `/live/<username>/<password>/<number>.ts`, with real ffmpeg: one
 * stream that plays on without a jump, in a format it can play, held only while it is read.
 */
import { execFile, spawn, spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { eq } from "drizzle-orm";
import { Effect } from "effect";
import { type RunningFakeSource, startFakeSource } from "@slipstream/fake-source";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { captures, channels as channelRows, segments } from "../src/db/schema.ts";
import { playerNumber } from "../src/player/output.ts";
import { joinArgs } from "../src/player/stream.ts";
import { Playback } from "../src/playback/service.ts";
import { Recorder } from "../src/recorder/engine.ts";
import { Browser, startTestServer, type TestServer } from "./harness.ts";

const run = promisify(execFile);
const available = (binary: string) => spawnSync(binary, ["-version"]).status === 0;
const ffmpeg = "ffmpeg";
const hasFfmpeg = available(ffmpeg) && available("ffprobe");
const sleep = (millis: number) => new Promise((resolve) => setTimeout(resolve, millis));

/** The ffmpegs that join segments for a player. */
const joining = async () =>
  (await run("ps", ["-A", "-o", "args="])).stdout
    .split("\n")
    .filter((line) => line.includes(joinArgs.join(" ")));

const probe = async (file: string, entries: string, stream = "v:0") =>
  (
    await run(
      "ffprobe",
      ["-v", "error", "-select_streams", stream, "-show_entries", entries, "-of", "json", file],
      { maxBuffer: 50_000_000 },
    )
  ).stdout;

/** The steps between a file's picture packets, in seconds. */
const steps = async (file: string) => {
  const { packets } = JSON.parse(await probe(file, "packet=dts_time")) as {
    packets: Array<{ dts_time: string }>;
  };
  const times = packets.map((packet) => Number(packet.dts_time));
  return times.slice(1).map((time, index) => time - times[index]!);
};

/** An antenna channel: 1080i MPEG-2 with AC-3, one ffmpeg per request. */
const antenna = async (): Promise<Server> => {
  const server = createServer((request, response) => {
    if (request.url === "/playlist.m3u") {
      const url = `http://${request.headers.host}/antenna.ts`;
      response.end(`#EXTM3U\n#EXTINF:-1 tvg-id="antenna",Antenna\n${url}\n`);
      return;
    }
    if (request.url === "/epg.xml") {
      response.end('<tv><channel id="antenna"><display-name>Antenna</display-name></channel></tv>');
      return;
    }
    const args =
      "-v error -re -f lavfi -i testsrc2=s=1920x1080:r=60000/1001,interlace -re -f lavfi -i sine=r=48000 -c:v mpeg2video -flags +ildct+ilme -g 15 -b:v 12M -maxrate 12M -bufsize 4M -c:a ac3 -f mpegts pipe:1";
    const child = spawn(ffmpeg, args.split(" "), { stdio: ["ignore", "pipe", "ignore"] });
    child.stdout.pipe(response);
    response.on("close", () => child.kill("SIGKILL"));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return server;
};

describe.skipIf(!hasFfmpeg)("a live stream for another player", { timeout: 90_000 }, () => {
  let server: TestServer;
  let fake: RunningFakeSource & { close(): Promise<void> };
  let broadcast: Server;
  let admin: Browser;
  let directory: string;

  const addSource = async (name: string, url: string) => {
    const source = await admin.request("POST", "/api/sources", {
      name,
      config: { _tag: "M3u", playlistUrl: `${url}/playlist.m3u`, guideUrl: `${url}/epg.xml` },
      refreshIntervalMinutes: 60,
      headers: {},
      guideCleanup: { removeDuplicates: true, rewrites: [] },
      enabled: true,
    });
    const { id } = source.json as { id: string };
    expect((await admin.request("POST", `/api/sources/${id}/refresh`)).status).toBe(200);
  };

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "slipstream-player-"));
    [server, fake, broadcast] = await Promise.all([
      startTestServer({ recorder: { segmentSeconds: 2, endGraceMs: 1000, keepRunningMs: 0 } }),
      startFakeSource(),
      antenna(),
    ]);
    admin = new Browser(server.url);
    await admin.request("POST", "/api/auth/setup", {
      username: "admin",
      displayName: "Admin",
      password: "correct horse battery staple",
    });
    await addSource("Fake", fake.url);
    const { port } = broadcast.address() as AddressInfo;
    await addSource("Antenna", `http://127.0.0.1:${port}`);
  }, 60_000);

  afterAll(async () => {
    await server?.close();
    await fake?.close();
    broadcast?.closeAllConnections();
    broadcast?.close();
    await rm(directory, { recursive: true, force: true });
  });

  const control = (body: unknown) =>
    fetch(`${fake.url}/control`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  const status = async (path: string) => (await fetch(`${server.url}/live/${path}`)).status;

  /** A profile with a player login of its name; returns the login's path in the API. */
  const player = async (username: string, access: Record<string, unknown> = {}) => {
    const made = await admin.request("POST", "/api/profiles", {
      displayName: username,
      avatarTone: "teal",
      access: { mayRecord: false, ...access },
    });
    const path = `/api/profiles/${(made.json as { id: string }).id}/player`;
    const login = { username, password: "secret1" };
    expect((await admin.request("PUT", path, login)).status).toBe(200);
    return path;
  };

  const channelId = async (name: string) =>
    (
      (await admin.request("GET", "/api/channels")).json as Array<{ id: string; name: string }>
    ).find((channel) => channel.name === name)!.id;

  const open = async (username: string, channel: string, method = "GET") => {
    const abort = new AbortController();
    const number = playerNumber(channel);
    const response = await fetch(`${server.url}/live/${username}/secret1/${number}.ts`, {
      method,
      signal: abort.signal,
    });
    return { response, close: () => abort.abort() };
  };

  /** Plays a channel for `seconds` and keeps what came. */
  const play = async (username: string, channel: string, seconds: number) => {
    const { response, close } = await open(username, channel);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("video/mp2t");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-accel-buffering")).toBe("no");
    const chunks: Array<Uint8Array> = [];
    const timer = setTimeout(close, seconds * 1000);
    try {
      for await (const chunk of response.body!) chunks.push(chunk);
      throw new Error("the stream ended by itself");
    } catch (error) {
      if ((error as Error).name !== "AbortError") throw error;
    } finally {
      clearTimeout(timer);
    }
    const file = join(directory, `${username}.ts`);
    await writeFile(file, Buffer.concat(chunks));
    return file;
  };

  const holders = async () =>
    (await server.run(server.service(Recorder).streams)).flatMap((stream) => stream.consumers);

  const quiet = async () => {
    await expect.poll(holders, { timeout: 5000, interval: 250 }).toEqual([]);
    await expect.poll(joining, { timeout: 5000, interval: 250 }).toEqual([]);
    expect(await server.run(server.service(Playback).liveSessions)).toEqual([]);
  };

  it("plays on without a jump", async () => {
    await player("ann");
    const found = await steps(await play("ann", "Serienwelt HD", 15));
    expect(found.length).toBeGreaterThan(14 * 25);
    expect(found.filter((step) => step <= 0 || step > 0.1)).toEqual([]);
  });

  it("plays on over a reconnect", async () => {
    await player("ben");
    await control({ dropAfter: 9 });
    const playing = play("ben", "Kunterbunt", 24);
    await sleep(8000);
    await control({ dropAfter: null });
    const found = await steps(await playing);
    const runs = await server.run(
      server.db.read
        .selectDistinct({ capture: captures.id, run: segments.runId })
        .from(segments)
        .innerJoin(captures, eq(captures.id, segments.captureId))
        .innerJoin(channelRows, eq(channelRows.id, captures.channelId))
        .where(eq(channelRows.name, "Kunterbunt"))
        .pipe(Effect.orDie),
    );
    expect(runs).toHaveLength(2);
    expect(new Set(runs.map((row) => row.capture)).size).toBe(1);
    expect(found.filter((step) => step <= 0)).toEqual([]);
    const jumps = found.filter((step) => step > 0.1);
    expect(jumps.length).toBeLessThanOrEqual(1);
    expect(jumps[0] ?? 0).toBeLessThan(10);
    // It went on after the drop: more than the nine seconds from before it.
    expect(found.length).toBeGreaterThan(14 * 25);
  });

  it("converts MPEG-2 and leaves H.264 alone", async () => {
    await player("cleo");
    const entries = "stream=codec_name,width,height,r_frame_rate,field_order";
    const streamOf = async (file: string) =>
      (JSON.parse(await probe(file, entries)) as { streams: Array<Record<string, unknown>> })
        .streams[0];
    const converted = await play("cleo", "Antenna", 15);
    expect(await streamOf(converted)).toMatchObject({
      codec_name: "h264",
      height: 1080,
      field_order: "progressive",
    });
    expect((await steps(converted)).filter((step) => step <= 0 || step > 0.1)).toEqual([]);
    expect(await streamOf(await play("cleo", "Nachrichten 24", 4))).toMatchObject({
      codec_name: "h264",
      width: 1280,
      height: 720,
      r_frame_rate: "50/1",
    });
  });

  const sent = async () =>
    ((await admin.request("GET", "/api/streams/conversions")).json as { streams: unknown }).streams;

  it("tells the admin how it converts for a player", async () => {
    await player("cara");
    for (const [channel, how] of [
      ["Antenna", { soundConverted: false, encoder: "software" }],
      ["Nachrichten 24", { soundConverted: false }],
    ] as const) {
      const { response, close } = await open("cara", channel);
      await response.body!.getReader().read();
      const [session] = await server.run(server.service(Playback).liveSessions);
      expect(await sent()).toEqual([{ playbackSessionId: session?.id, ...how }]);
      close();
      await quiet();
      expect(await sent()).toEqual([]);
    }
  });

  it("a player that goes frees its stream", async () => {
    await player("dan");
    const { response, close } = await open("dan", "Serienwelt HD");
    await response.body!.getReader().read();
    expect(await holders()).toHaveLength(1);
    expect(await joining()).toHaveLength(1);
    close();
    await quiet();
    // One that only asks what is there holds nothing either.
    const asked = await open("dan", "Serienwelt HD", "HEAD");
    expect(asked.response.status).toBe(200);
    await quiet();
    // Nor one that goes before the first picture.
    const leaving = new AbortController();
    const early = fetch(`${server.url}/live/dan/secret1/${playerNumber("Testbild Kurz")}.ts`, {
      signal: leaving.signal,
    });
    await sleep(700);
    expect(await holders()).toHaveLength(1);
    leaving.abort();
    await expect(early).rejects.toThrow("aborted");
    await quiet();
  });

  it("frees its stream at once, also in the middle of sending", async () => {
    await player("dora");
    const { response, close } = await open("dora", "Sportkanal F1 HD");
    expect(response.status).toBe(200);
    // Nobody reads the body, so the joining ffmpeg comes to wait with output it can't write.
    await sleep(15_000);
    expect(await holders()).toHaveLength(1);
    const from = Date.now();
    close();
    await expect.poll(holders, { timeout: 5000, interval: 50 }).toEqual([]);
    expect(Date.now() - from).toBeLessThan(1000);
    await quiet();
  });

  it("a second stream over the limit gets 429, and plays once the first closed", async () => {
    await player("eve", { maxStreams: 1 });
    const first = await open("eve", "Serienwelt HD");
    expect(first.response.status).toBe(200);
    expect((await open("eve", "Kunterbunt")).response.status).toBe(429);
    // Changing channels: the new stream is asked for just before the old one is gone.
    const second = open("eve", "Kunterbunt");
    await sleep(300);
    first.close();
    const { response, close } = await second;
    expect(response.status).toBe(200);
    close();
    await quiet();
  });

  it("a removed login ends the stream within 15 s", async () => {
    const path = await player("finn");
    const { response } = await open("finn", "Serienwelt HD");
    expect(response.status).toBe(200);
    expect((await admin.request("DELETE", path)).status).toBe(204);
    const from = Date.now();
    await response.arrayBuffer().catch(() => undefined);
    expect(Date.now() - from).toBeLessThan(15_000);
    await quiet();
  });

  it("a channel taken from the profile ends within 15 s", async () => {
    const path = await player("fay");
    const { response } = await open("fay", "Serienwelt HD");
    expect(response.status).toBe(200);
    const access = { mayRecord: false, channelIds: [await channelId("Kunterbunt")] };
    const changed = await admin.request("PATCH", path.replace(/\/player$/u, ""), { access });
    expect(changed.status).toBe(200);
    const from = Date.now();
    await response.arrayBuffer().catch(() => undefined);
    expect(Date.now() - from).toBeLessThan(15_000);
    await quiet();
  });

  it("a player that stopped reading doesn't keep its stream", async () => {
    await player("gus");
    const { response } = await open("gus", "Sportkanal F1 HD");
    expect(response.status).toBe(200);
    // Nothing reads the body: what fits in the buffers in between is all that gets sent.
    await expect.poll(holders, { timeout: 75_000, interval: 1000 }).toEqual([]);
    await quiet();
  });

  it("answers what it can't play", async () => {
    await player("hal", { channelIds: [await channelId("Kunterbunt")] });
    expect(await status("hal/secret1/abc.ts")).toBe(400);
    expect(await status("hal/secret1/7.ts")).toBe(404);
    expect(await status(`hal/secret1/${playerNumber("Serienwelt HD")}.ts`)).toBe(404);
    expect(await status(`hal/wrong-one/${playerNumber("Kunterbunt")}.ts`)).toBe(401);
  });
});
