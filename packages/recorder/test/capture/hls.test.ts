import { spawnSync } from "node:child_process";
import { createCipheriv } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Stream } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addressesOf, bestVariant, openInput, parseMediaPlaylist } from "../../src/capture/hls.ts";
import { captureArgs } from "../../src/capture/ffmpeg.ts";
import { readTracks, tsJoiner } from "../../src/capture/ts-join.ts";

const MASTER = [
  "#EXTM3U",
  '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Spanish",URI="spanish.m3u8"',
  '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="English",DEFAULT=YES,URI="audio.m3u8"',
  '#EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=9000000,BANDWIDTH=1042180,AUDIO="audio"',
  "low.m3u8",
  '#EXT-X-STREAM-INF:BANDWIDTH=3321280,AUDIO="audio"',
  "video.m3u8",
  '#EXT-X-STREAM-INF:BANDWIDTH=640930,AUDIO="audio"',
  "lowest.m3u8",
].join("\n");

/** A playlist whose one piece comes after `line`. */
const tag = (line: string) => parseMediaPlaylist(`#EXTM3U\n${line}\n#EXTINF:1,\na`, "http://t/");

describe("playlists", () => {
  it("takes the highest bandwidth and its default sound", () => {
    expect(bestVariant(MASTER)).toBe(1);
    expect(bestVariant("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nonly.m3u8")).toBeNull();
    expect(bestVariant("#EXTM3U\n#EXTINF:5,\n1.ts")).toBeNull();
    expect(addressesOf(MASTER, "http://tv/x/master.m3u8?t=1")).toEqual({
      main: "http://tv/x/video.m3u8",
      audio: "http://tv/x/audio.m3u8",
    });
    expect(addressesOf("#EXTM3U\n#EXTINF:5,\n1.ts", "http://tv/a.m3u8")).toEqual({
      main: "http://tv/a.m3u8",
      audio: null,
    });
  });

  it("reads pieces with their keys and breaks, and leaves other kinds alone", () => {
    const list = parseMediaPlaylist(
      [
        "#EXTM3U\r",
        "#EXT-X-TARGETDURATION:5\r",
        "#EXT-X-MEDIA-SEQUENCE:7",
        '#EXT-X-KEY:METHOD=AES-128,URI="k1",IV=0x01',
        "#EXT-X-PROGRAM-DATE-TIME:2026-12-26T12:00:00.000Z",
        "#EXTINF:5.0,",
        "a.ts",
        "#EXT-X-DISCONTINUITY",
        "#EXT-X-KEY:METHOD=NONE",
        "#EXTINF:4,",
        "b.ts",
      ].join("\n"),
      "http://tv/x/v.m3u8",
    );
    expect(list).toMatchObject({ ended: false, targetSeconds: 5 });
    expect(list?.pieces[0]).toMatchObject({
      sequence: 7,
      url: "http://tv/x/a.ts",
      restarts: false,
    });
    expect(list?.pieces[0]?.key?.iv?.toString("hex")).toBe("01".padStart(32, "0"));
    expect(list?.pieces[1]).toMatchObject({
      sequence: 8,
      restarts: true,
      key: null,
      sentAt: Date.parse("2026-12-26T12:00:05.000Z"),
    });
    expect(tag("#EXT-X-MEDIA-SEQUENCE:NaN")).toBeNull();
    expect(tag("#EXT-X-TARGETDURATION:99999999")?.targetSeconds).toBe(60);
    expect(tag('#EXT-X-MAP:URI="init.mp4"')).toBeNull();
    expect(tag('#EXT-X-KEY:METHOD=SAMPLE-AES,URI="k"')).toBeNull();
  });
});

const ffmpeg = "ffmpeg";
const hasFfmpeg = spawnSync(ffmpeg, ["-version"]).status === 0;

const run = (binary: string, ...args: Array<string>) => {
  const done = spawnSync(binary, ["-v", "error", ...args], { encoding: "utf8" });
  if (done.status !== 0) throw new Error(done.stderr);
  return done.stdout;
};

/*
 * A channel as Pluto TV sends it: sound in its own playlist, and at the ad and back the
 * timestamps start over, the tracks get other numbers and the picture's files carry sound too.
 */
describe.skipIf(!hasFfmpeg)("a channel with ad breaks", () => {
  const key = Buffer.from("0123456789abcdef");
  const files = new Map<string, Buffer | string>();
  let dir = "";
  let base = "";
  const server = createServer((request, response) => {
    const path = request.url!.split("?")[0]!;
    if (path === "/endless.m3u8") return void response.write(Buffer.alloc(2000, 0x47));
    const file = files.get(path);
    if (file === undefined || request.headers["user-agent"] !== "tv") response.writeHead(404).end();
    else response.end(file);
  });

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "slipstream-hls-test-"));
    const parts = [
      { offset: 31680, pids: 0x50, hz: 300, withSound: false },
      { offset: 0, pids: 0x100, hz: 600, withSound: true, clipBefore: true },
      { offset: 95440, pids: 0x50, hz: 300, withSound: false },
    ];
    const lists = { v: [] as Array<string>, a: [] as Array<string> };
    const sequence = { v: 5, a: 5 };
    for (const [index, part] of parts.entries()) {
      const source = join(dir, `${index}.ts`);
      const encode = [
        "-f",
        "lavfi",
        "-i",
        "testsrc2=size=160x90:rate=25:duration=4",
        "-f",
        "lavfi",
        "-i",
        `sine=frequency=${part.hz}:sample_rate=48000:duration=4`,
        "-c:v",
        "mpeg2video",
        "-g",
        "25",
        "-c:a",
        "aac",
      ];
      run(ffmpeg, ...encode, "-f", "mpegts", source);
      for (const [kind, maps] of [
        ["v", part.withSound ? ["-map", "0:v", "-map", "0:a"] : ["-map", "0:v"]],
        ["a", ["-map", "0:a"]],
      ] as const) {
        const copy = ["-i", source, ...maps, "-c", "copy", "-mpegts_start_pid"];
        const cut = ["-f", "segment", "-segment_time", "2", "-initial_offset", `${part.offset}`];
        run(ffmpeg, ...copy, `${part.pids}`, ...cut, join(dir, `${kind}${index}-%d.ts`));
        for (const piece of [0, 1]) {
          // A clip of 5 pictures that only the picture's playlist has.
          if (part.clipBefore && kind === "v" && piece === 0) {
            const clip = join(dir, "clip.ts");
            run(ffmpeg, "-i", source, "-map", "0:v", "-c", "copy", "-frames:v", "5", clip);
            files.set("/clip.ts", await readFile(clip));
            sequence.v += 1;
            lists.v.push(
              "#EXT-X-DISCONTINUITY",
              "#EXT-X-KEY:METHOD=NONE",
              "#EXTINF:0.2,",
              "/clip.ts",
            );
            lists.v.push(`#EXT-X-KEY:METHOD=AES-128,URI="/key"`);
          }
          const iv = Buffer.alloc(16);
          iv.writeUInt32BE(sequence[kind], 12);
          sequence[kind] += 1;
          const cipher = createCipheriv("aes-128-cbc", key, iv);
          const name = `/${kind}${index}-${piece}.ts`;
          const plain = await readFile(join(dir, name));
          files.set(name, Buffer.concat([cipher.update(plain), cipher.final()]));
          if (index > 0 && piece === 0) lists[kind].push("#EXT-X-DISCONTINUITY");
          lists[kind].push("#EXTINF:2,", name);
          // The same piece once more, called a new row in one playlist only.
          if (index === 2 && piece === 0) {
            const again = Buffer.alloc(16);
            again.writeUInt32BE(sequence[kind], 12);
            sequence[kind] += 1;
            const second = createCipheriv("aes-128-cbc", key, again);
            files.set(`/again-${kind}.ts`, Buffer.concat([second.update(plain), second.final()]));
            if (kind === "a") lists.a.push("#EXT-X-DISCONTINUITY");
            lists[kind].push("#EXTINF:2,", `/again-${kind}.ts`);
          }
        }
      }
    }
    for (const [kind, name] of [
      ["v", "video"],
      ["a", "audio"],
    ] as const) {
      const head = ["#EXTM3U", "#EXT-X-MEDIA-SEQUENCE:5", '#EXT-X-KEY:METHOD=AES-128,URI="/key"'];
      files.set(`/${name}.m3u8`, [...head, ...lists[kind], "#EXT-X-ENDLIST"].join("\n"));
    }
    files.set("/key", key);
    files.set("/master.m3u8", MASTER);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 60_000);

  afterAll(async () => {
    server.closeAllConnections();
    server.close();
    await rm(dir, { recursive: true, force: true });
  });

  const opened = (path: string) =>
    Effect.runPromise(
      openInput({ url: `${base}${path}`, userAgent: "tv" }, new AbortController().signal),
    );

  it("becomes one stream without a jump, picture and sound in step", async () => {
    const { joined } = await opened("/master.m3u8?token=1");
    const chunks = await Effect.runPromise(Stream.runCollect(joined!));
    const out = join(dir, "joined.ts");
    await writeFile(out, Buffer.concat(chunks));

    const show = ["-show_entries", "stream=codec_name,id", "-of", "csv=p=0"];
    expect(new Set(run("ffprobe", ...show, out).match(/\w+,0x\w+/g))).toEqual(
      new Set(["mpeg2video,0x100", "aac,0x101"]),
    );
    const times = (track: string) =>
      run(
        ...(["ffprobe", "-select_streams", track, "-show_entries", "packet=dts_time"] as const),
        "-of",
        "csv=p=0",
        out,
      )
        .split("\n")
        .flatMap((line) => (Number.parseFloat(line) > 0 ? [Number.parseFloat(line)] : []));
    const [video, audio] = [times("v"), times("a")];
    expect(video).toHaveLength(305);
    for (const track of [video, audio]) {
      const steps = track.slice(1).map((time, index) => time - track[index]!);
      // Sound may overlap by part of a frame (21 ms) at a break.
      expect(Math.min(...steps)).toBeGreaterThan(-0.022);
      expect(Math.max(...steps)).toBeLessThan(track === audio ? 0.25 : 0.085);
      // Sound waits out the clip it lacks, instead of running ahead of the picture from there.
      expect(steps.filter((step) => step > 0.15)).toHaveLength(track === audio ? 1 : 0);
      expect(track.at(-1)! - track[0]!).toBeGreaterThan(11.8);
      expect(track.at(-1)! - track[0]!).toBeLessThan(12.5);
    }
    expect(Math.abs(video[0]! - audio[0]!)).toBeLessThan(0.1);
    // ffmpeg reads it all, with no complaint about lost packets.
    const read = spawnSync(ffmpeg, [
      "-v",
      "warning",
      "-threads",
      "1",
      "-i",
      out,
      "-f",
      "null",
      "-",
    ]);
    expect(read.stderr.toString()).toBe("");
  }, 30_000);

  it("keeps the sound in step after a stretch without any", async () => {
    const pieces: Array<Buffer> = [];
    for (const [index, seconds] of [2, 12, 2].entries()) {
      const piece = join(dir, `quiet-${index}.ts`);
      const picture = ["-f", "lavfi", "-i", `testsrc2=size=160x90:rate=25:duration=${seconds}`];
      const sound = ["-f", "lavfi", "-i", `sine=sample_rate=48000:duration=${seconds}`];
      const codecs = ["-c:v", "mpeg2video", "-g", "25", "-c:a", "aac"];
      run(ffmpeg, ...picture, ...(index === 1 ? [] : sound), ...codecs, "-f", "mpegts", piece);
      pieces.push(await readFile(piece));
    }
    const { video, audio } = readTracks(pieces[0]!);
    const input = tsJoiner({ video: video[0]!, audio: audio[0]! }).input("both");
    const output = { segmentSeconds: 60, listFile: "quiet.csv", segmentPattern: "quiet-out%d.ts" };
    const done = spawnSync(ffmpeg, captureArgs({ url: "", piped: true }, output), {
      cwd: dir,
      input: Buffer.concat(pieces.map((piece) => input.add(piece, 2, true))),
    });
    expect(done.status).toBe(0);
    const last = (track: string) =>
      Number.parseFloat(
        run(
          ...(["ffprobe", "-select_streams", track, "-show_entries", "packet=dts_time"] as const),
          "-of",
          "csv=p=0",
          join(dir, "quiet-out0.ts"),
        )
          .trim()
          .split("\n")
          .at(-1)!,
      );
    expect(last("v")).toBeGreaterThan(15);
    expect(Math.abs(last("v") - last("a"))).toBeLessThan(0.2);
    // Opened during the silence, it ends when the sound comes, so that the next run has it.
    const silent = tsJoiner({ video: video[0]! }).input("both");
    expect(silent.add(pieces[1]!, 12, true).length).toBeGreaterThan(0);
    expect(() => silent.add(pieces[2]!, 2, true)).toThrow("audio came later");
  });

  it("keeps the source's headers on the channel's own origin", async () => {
    const asked: Array<string> = [];
    const provider = createServer((request, response) => {
      asked.push(`${request.url} ${String(request.headers["x-key"])}`);
      const away = request.url === "/live.m3u8" ? "/hop.m3u8" : `${base}/master.m3u8`;
      response.writeHead(302, { location: away }).end();
    });
    const seen: Array<unknown> = [];
    const note = (request: IncomingMessage) => seen.push(request.headers["x-key"]);
    server.on("request", note);
    await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
    try {
      const url = `http://127.0.0.1:${(provider.address() as AddressInfo).port}/live.m3u8`;
      const input = { url, userAgent: "tv", headers: { "x-key": "secret" } };
      const { joined } = await Effect.runPromise(openInput(input, new AbortController().signal));
      expect(joined).not.toBeNull();
      expect(asked).toEqual(["/live.m3u8 secret", "/hop.m3u8 secret"]);
      expect(seen.length).toBeGreaterThan(4);
      expect(new Set(seen)).toEqual(new Set([undefined]));
    } finally {
      server.off("request", note);
      provider.close();
    }
  });

  it("asks again when the channel's first answer fails", async () => {
    let asked = 0;
    const provider = createServer((_, response) => {
      asked += 1;
      if (asked === 1) response.destroy();
      else response.writeHead(302, { location: `${base}/master.m3u8` }).end();
    });
    await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
    try {
      const url = `http://127.0.0.1:${(provider.address() as AddressInfo).port}/live.m3u8`;
      const input = { url, userAgent: "tv" };
      const { joined } = await Effect.runPromise(openInput(input, new AbortController().signal));
      expect(joined).not.toBeNull();
      expect(asked).toBe(2);
    } finally {
      provider.close();
    }
  });

  it("leaves everything else to ffmpeg", async () => {
    files.set("/mp4.m3u8", '#EXTM3U\n#EXT-X-MAP:URI="i.mp4"\n#EXTINF:2,\n1.m4s');
    files.set("/mp4-master.m3u8", MASTER.replace("video.m3u8", "mp4.m3u8"));
    for (const path of ["/gone.m3u8", "/endless.m3u8", "/live.ts", "/mp4.m3u8"]) {
      expect(await opened(path)).toMatchObject({ program: null, joined: null });
    }
    expect(await opened("/mp4-master.m3u8")).toEqual({ program: 1, joined: null });
    expect(await opened("/gone.m3u8")).toMatchObject({ problem: "HTTP error 404" });
  });
});
