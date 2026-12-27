/**
 * Commercial breaks: what the two scans of a recording's file add up to, where that is in
 * playback, and that a finished recording gets them once, from a stand-in for Comskip.
 */
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { DateTime, Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { storeStreamInfo } from "../src/db/codec.ts";
import { captures, recordings, segments } from "../src/db/schema.ts";
import { combineBreaks, parseEdl, toPosition } from "../src/recordings/breaks.ts";
import { Browser, startTestServer, type TestServer } from "./harness.ts";

const span = (start: number, end: number) => ({ start, end });

describe("parseEdl", () => {
  it("reads start and end and skips anything else", () => {
    expect(parseEdl("67.23\t189.72\t0\n\nnonsense\n300.00\t200.00\t0\n")).toEqual([
      span(67.23, 189.72),
    ]);
  });
});

describe("combineBreaks", () => {
  it("takes the broad scan's break and is sure of the part the strict one confirms", () => {
    expect(combineBreaks([span(100, 300)], [span(110, 260)], 3600)).toEqual([
      { start: 100, end: 300, sure: span(110, 260) },
    ]);
  });

  it("is not sure of what only one scan found", () => {
    expect(combineBreaks([span(900, 1000)], [span(100, 300)], 3600)).toEqual([
      span(100, 300),
      span(900, 1000),
    ]);
  });

  it("shrinks a break too long to be one to what both agree on", () => {
    // The Price Is Right: the programme ran until 1108.
    expect(combineBreaks([span(822, 1289)], [span(1213, 1289)], 3600)).toEqual([
      { ...span(1213, 1289), sure: span(1213, 1289) },
    ]);
  });

  it("leaves out what touches the start or end of the recording, and what is too short", () => {
    const found = [span(0, 355), span(1000, 1010), span(3400, 3600)];
    expect(combineBreaks(found, found, 3600)).toEqual([]);
  });
});

describe("toPosition", () => {
  it("leaves out the time a lost signal cost, which the file's clock keeps", () => {
    const parts = [
      { startMs: 1_000_000, durationMs: 60_000 },
      { startMs: 1_090_000, durationMs: 60_000 },
    ];
    expect(toPosition(parts, 30_000)).toBe(30_000);
    expect(toPosition(parts, 75_000)).toBe(60_000);
    expect(toPosition(parts, 100_000)).toBe(70_000);
    expect(toPosition(parts, 999_000)).toBe(120_000);
  });
});

describe("findBreaks", () => {
  let server: TestServer;
  let admin: Browser;
  let recordingId: string;
  const minutes = 20;
  const from = Date.now() - 2 * 3_600_000;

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
    const channelId = (channel.json as { id: string }).id;
    const directory = join(server.root, "cache", "captures", "capture-1");
    mkdirSync(directory, { recursive: true });
    const rows = Array.from({ length: minutes }, (_, sequence) => {
      const path = `r0001-${sequence}.ts`;
      writeFileSync(join(directory, path), "segment");
      return {
        captureId: "capture-1",
        sequence,
        runId: "run-1",
        startMs: from + sequence * 60_000,
        durationMs: 60_000,
        bytes: 7,
        path,
      };
    });
    await server.run(
      Effect.gen(function* () {
        yield* server.db.write.insert(captures).values({
          id: "capture-1",
          channelId,
          sourceStreamId: "stream-1",
          streamInfo: storeStreamInfo({
            container: "mpegts",
            audio: [{ codec: "aac", channels: 2 }],
            probedAt: DateTime.makeUnsafe(0),
          }),
          startedAt: from,
          endedAt: from + minutes * 60_000,
          state: "stopped",
          stats: { bytes: 7 * minutes, segments: minutes, reconnects: 0 },
          directory,
        });
        yield* server.db.write.insert(segments).values(rows);
      }),
    );
    const created = await admin.request("POST", "/api/recordings", {
      _tag: "Manual",
      channelId,
      range: {
        start: new Date(Date.now() - 60_000).toISOString(),
        end: new Date(Date.now() + 3_600_000).toISOString(),
      },
      title: "Big race",
    });
    recordingId = (created.json as { id: string }).id;
    await server.run(
      server.db.write
        .update(recordings)
        .set({ state: "completed", start: from, end: from + minutes * 60_000 })
        .where(eq(recordings.id, recordingId)),
    );
    await server.writeRecordingFiles();
  });

  afterAll(async () => {
    await server?.close();
  });

  /** An executable that stands in for Comskip. */
  const standIn = (name: string, body: string) => {
    const path = join(server.root, name);
    writeFileSync(path, `#!/bin/sh\n${body}\n`);
    chmodSync(path, 0o755);
    return path;
  };
  const breaks = async () =>
    ((await admin.request("GET", `/api/recordings/${recordingId}`)).json as { breaks?: unknown })
      .breaks;

  it("stores nothing while Comskip cannot run, so it is tried again", async () => {
    await expect(server.findBreaks(join(server.root, "missing"))).rejects.toThrow("Cannot run");
    expect(await breaks()).toBeUndefined();
  });

  /** Switches looking for commercials on or off, as Settings does. */
  const setLooking = async (lookForBreaks: boolean) => {
    const { json } = await admin.request("GET", "/api/settings/recording");
    const saved = await admin.request("PUT", "/api/settings/recording", {
      ...(json as object),
      lookForBreaks,
    });
    expect(saved.status).toBe(200);
  };

  it("looks at nothing while an admin has it switched off", async () => {
    await setLooking(false);
    await server.findBreaks(join(server.root, "missing"));
    expect(await breaks()).toBeUndefined();
    await setLooking(true);
  });

  it("judges a recording with both settings, decoding it once", async () => {
    const log = join(server.root, "calls");
    const comskip = standIn(
      "comskip",
      `for a; do
  case $a in
    --ini=*) ini=$(basename "\${a#--ini=}");;
    --output=*) out="\${a#--output=}";;
    --csvout) csv=1;;
  esac
  in="$a"
done
echo "$ini \${in##*.}" >> "${log}"
name=$(basename "\${in%.*}")
[ -z "$csv" ] || echo measured > "$out/$name.csv"
if [ "$ini" = broad.ini ]; then
  printf '100.00\\t300.00\\t0\\n600.00\\t700.00\\t0\\n' > "$out/$name.edl"
else
  printf '120.50\\t290.00\\t0\\n' > "$out/$name.edl"
fi`,
    );
    await server.findBreaks(comskip);
    expect(await breaks()).toEqual([
      { startMs: 100_000, endMs: 300_000, sure: { startMs: 120_500, endMs: 290_000 } },
      { startMs: 600_000, endMs: 700_000 },
    ]);
    // Once: the next pass finds nothing to do.
    await server.findBreaks(comskip);
    expect(readFileSync(log, "utf8")).toBe("broad.ini ts\nstrict.ini csv\n");
  });
});
