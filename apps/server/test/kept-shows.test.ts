/**
 * Kept shows: a show paused for long stays in the live cache past the rewind window, so its
 * profile can finish it later (Settings › Recording › Live TV › "Keep a paused show").
 */
import { DAY, HOUR, MINUTE } from "@slipstream/domain";
import { KeptStretches } from "@slipstream/recorder";
import { Context, Effect, Layer } from "effect";
import { and, eq, gte, lt } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { captures, channels, programmes, segments, sources, users } from "../src/db/schema.ts";
import {
  deleteKept,
  keptById,
  type KeptRow,
  KeptStretchesLive,
  loadKept,
  putKept,
} from "../src/kept/store.ts";
import { Db } from "../src/db/client.ts";
import { KeptShows } from "../src/kept/service.ts";
import { Playback } from "../src/playback/service.ts";
import { Recorder } from "../src/recorder/engine.ts";
import { Browser, startTestServer, type TestServer } from "./harness.ts";
import { fetchMedia } from "./support.ts";

const servers: TestServer[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
});

/** A server with two channels and two profiles, for the rows alone. */
const setUpRows = async () => {
  const server = await startTestServer();
  servers.push(server);
  await server.run(
    Effect.gen(function* () {
      yield* server.db.write
        .insert(channels)
        .values(["one", "two"].map((id) => ({ id, name: id, favourite: false, hidden: false })));
      yield* server.db.write.insert(users).values(
        ["lisa", "tom"].map((id) => ({
          id,
          username: id,
          displayName: id,
          role: "user" as const,
          passwordHash: "!",
          createdAt: 0,
        })),
      );
    }).pipe(Effect.orDie),
  );
  const now = Date.now();
  const row = (id: string, fields: Partial<KeptRow> = {}): KeptRow => ({
    id,
    userId: "lisa",
    channelId: "one",
    title: "Tatort",
    subtitle: null,
    fromMs: now - 30 * HOUR,
    toMs: now - 28 * HOUR,
    spotMs: now - 29 * HOUR,
    pausedAt: now - 29 * HOUR,
    keepUntil: now + DAY,
    ...fields,
  });
  const stretches = await server.run(
    Layer.build(KeptStretchesLive).pipe(
      Effect.map((context) => Context.get(context, KeptStretches)),
      Effect.provideService(Db, server.db),
      Effect.scoped,
    ),
  );
  return { server, now, row, stretches, ...server.db };
};

describe("the kept shows' rows", () => {
  it("holds one show per profile and channel, the newer pause", async () => {
    const { server, now, row, write, read } = await setUpRows();
    await server.run(putKept(write, row("a")));
    await server.run(putKept(write, row("b", { userId: "tom" })));
    await server.run(putKept(write, row("c", { channelId: "two", pausedAt: now })));
    await server.run(putKept(write, row("d", { spotMs: now - HOUR, title: null })));
    expect((await server.run(loadKept(read, "lisa"))).map((kept) => kept.id)).toEqual(["c", "d"]);
    expect(await server.run(keptById(read, "a"))).toBeUndefined();
    expect(await server.run(keptById(read, "d"))).toEqual(
      row("d", { spotMs: now - HOUR, title: null }),
    );
    await server.run(deleteKept(write, "d"));
    expect((await server.run(loadKept(read, "lisa"))).map((kept) => kept.id)).toEqual(["c"]);
    expect((await server.run(loadKept(read, "tom"))).map((kept) => kept.id)).toEqual(["b"]);
  });

  it("keeps their stretches until their days are over, then forgets them", async () => {
    const { server, now, row, stretches, write, read } = await setUpRows();
    await server.run(putKept(write, row("a")));
    await server.run(putKept(write, row("b", { userId: "tom", keepUntil: now + 7 * DAY })));
    const stretch = { channelId: "one", fromMs: now - 30 * HOUR, toMs: now - 28 * HOUR };
    expect(await server.run(stretches.ranges)).toEqual([stretch, stretch]);
    server.advance(DAY + HOUR);
    expect(await server.run(stretches.ranges)).toEqual([stretch]);
    expect(await server.run(keptById(read, "a"))).toBeUndefined();
  });

  it("lets go of the one left alone the longest, not of an older one being watched", async () => {
    const { server, now, row, stretches, write, read } = await setUpRows();
    await server.run(putKept(write, row("new", { keepUntil: now + 7 * DAY })));
    await server.run(putKept(write, row("old", { userId: "tom", pausedAt: now })));
    expect(await server.run(stretches.dropOldest)).toBe(true);
    expect(await server.run(keptById(read, "old"))).toBeUndefined();
    expect(await server.run(keptById(read, "new"))).toBeDefined();
    expect(await server.run(stretches.dropOldest)).toBe(true);
    expect(await server.run(stretches.dropOldest)).toBe(false);
  });
});

interface Kept {
  readonly id: string;
  readonly channelId: string;
  readonly title?: string;
  readonly from: string;
  readonly to: string;
  readonly spot: string;
  readonly keepUntil: string;
}

const password = "correct horse battery staple";
const iso = (ms: number) => new Date(ms).toISOString();
const list = async (client: Browser) =>
  ((await client.request("GET", "/api/playback/kept")).json as Kept[]).map((kept) => kept.id);

/** Takes a stretch out of a channel's cache, as when nobody watched it then. */
const cut = (server: TestServer, channelId: string, fromMs: number, toMs: number) =>
  server.run(
    server.db.write
      .delete(segments)
      .where(
        and(
          eq(segments.captureId, `capture-${channelId}`),
          gte(segments.startMs, fromMs),
          lt(segments.startMs, toMs),
        ),
      )
      .pipe(Effect.orDie),
  );

/**
 * A server that keeps paused shows, with a channel whose cache holds the last six hours in
 * one-minute pieces, and two shows in its guide: one that ended half an hour ago and the one on
 * air. A second channel has no guide.
 */
const setUp = async (keepPausedDays = 7) => {
  const server = await startTestServer();
  servers.push(server);
  const admin = new Browser(server.url);
  await admin.request("POST", "/api/auth/setup", {
    username: "admin",
    displayName: "Admin",
    password,
  });
  await admin.request("PUT", "/api/settings/live", {
    keepRunning: 1,
    keepBufferMinutes: 60,
    keepPausedDays,
  });
  const now = Date.now();
  const add = async (name: string) => {
    const made = await admin.request("POST", "/api/channels", {
      name,
      favourite: false,
      hidden: false,
    });
    const channelId = (made.json as { id: string }).id;
    await server.run(
      Effect.gen(function* () {
        const { write } = server.db;
        yield* write.insert(captures).values({
          id: `capture-${channelId}`,
          channelId,
          sourceStreamId: `stream-${channelId}`,
          startedAt: now - 6 * HOUR,
          endedAt: now,
          state: "stopped",
          stats: { bytes: 1, segments: 360, reconnects: 0 },
          directory: "/nowhere",
        });
        yield* write.insert(segments).values(
          Array.from({ length: 360 }, (_, sequence) => ({
            captureId: `capture-${channelId}`,
            sequence,
            runId: "run",
            startMs: now - 6 * HOUR + sequence * MINUTE,
            durationMs: MINUTE,
            bytes: 1,
            path: `${sequence}.ts`,
          })),
        );
      }).pipe(Effect.orDie),
    );
    return channelId;
  };
  const channelId = await add("Sport");
  const noGuide = await add("Camera");
  await server.run(
    Effect.gen(function* () {
      const { write } = server.db;
      yield* write.insert(sources).values({
        id: "s1",
        name: "Test",
        config: "{}",
        refreshIntervalMinutes: 60,
        headers: {},
        guideCleanup: { removeDuplicates: true, rewrites: [] },
        enabled: false,
        health: "unknown",
      });
      yield* write
        .update(channels)
        .set({ guideChannelId: "sport" })
        .where(eq(channels.id, channelId));
      const show = {
        sourceId: "s1",
        guideChannelId: "sport",
        categories: [],
        repeat: false,
        live: false,
      };
      yield* write.insert(programmes).values([
        { ...show, id: "p1", start: now - 90 * MINUTE, end: now - 30 * MINUTE, title: "The match" },
        { ...show, id: "p2", start: now - 30 * MINUTE, end: now + 30 * MINUTE, title: "The talk" },
      ]);
    }).pipe(Effect.orDie),
  );
  const pause = async (client: Browser, spotMs: number, on = channelId) => {
    const answer = await client.request("POST", "/api/playback/kept", {
      channelId: on,
      spot: iso(spotMs),
    });
    return { status: answer.status, kept: answer.json as Kept };
  };
  /** Another profile, signed in on its own device. */
  const profile = async (access: Record<string, unknown> = {}) => {
    const made = await admin.request("POST", "/api/profiles", {
      displayName: "Mia",
      avatarTone: "rose",
      access: { mayRecord: true, ...access },
    });
    expect(made.status).toBe(200);
    const client = new Browser(server.url);
    await client.request("POST", "/api/auth/login", { username: "admin", password });
    const id = (made.json as { id: string }).id;
    expect((await client.request("POST", `/api/profiles/${id}/switch`, {})).status).toBe(200);
    return { id, client };
  };
  return { server, admin, now, channelId, noGuide, pause, profile };
};

describe("keeping a paused show", () => {
  it("does nothing while the setting is off", async () => {
    const { admin, now, pause } = await setUp(0);
    const answer = await pause(admin, now - 40 * MINUTE);
    expect(answer).toEqual({ status: 200, kept: null });
    expect(await list(admin)).toEqual([]);
  });

  it("keeps the show at the spot, not the one on air, with the house's extra time", async () => {
    const { admin, now, channelId, pause } = await setUp();
    const { status, kept } = await pause(admin, now - 40 * MINUTE);
    expect(status).toBe(200);
    expect(kept).toMatchObject({
      channelId,
      title: "The match",
      from: iso(now - 90 * MINUTE),
      // Ten minutes after the end is what a house starts with.
      to: iso(now - 20 * MINUTE),
      spot: iso(now - 40 * MINUTE),
    });
    expect(Math.abs(Date.parse(kept.keepUntil) - now - 7 * DAY)).toBeLessThan(MINUTE);
  });

  it("keeps an hour before and three after without a guide", async () => {
    const { admin, now, noGuide, pause } = await setUp();
    const { kept } = await pause(admin, now - 40 * MINUTE, noGuide);
    expect(kept.title).toBeUndefined();
    expect(kept.from).toBe(iso(now - 100 * MINUTE));
    expect(kept.to).toBe(iso(now + 140 * MINUTE));
  });

  it("counts the spot in what there is to play when a stretch before it is missing", async () => {
    const { server, admin, now, channelId, pause } = await setUp();
    await cut(server, channelId, now - 80 * MINUTE, now - 60 * MINUTE);
    const { kept } = await pause(admin, now - 40 * MINUTE);
    expect(kept.from).toBe(iso(now - 90 * MINUTE));
    // 50 minutes after the start, 20 of them missing: 30 minutes into what plays.
    expect(kept.spot).toBe(iso(now - 60 * MINUTE));
  });

  it("refuses a spot without a picture and a channel the profile doesn't see", async () => {
    const { admin, now, channelId, noGuide, pause, profile } = await setUp();
    const missing = await pause(admin, now - 7 * HOUR);
    expect(missing).toMatchObject({ status: 404, kept: { _tag: "RangeNotCaptured" } });
    const { client } = await profile({ channelIds: [noGuide] });
    expect((await pause(client, now - HOUR, channelId)).kept).toMatchObject({ _tag: "NotFound" });
    expect((await pause(client, now - HOUR, noGuide)).status).toBe(200);
  });

  it("holds one per profile and channel, and shows each only its own", async () => {
    const { admin, now, pause, profile } = await setUp();
    const { client } = await profile();
    const first = (await pause(admin, now - 50 * MINUTE)).kept;
    const other = (await pause(client, now - 50 * MINUTE)).kept;
    const second = (await pause(admin, now - 20 * MINUTE)).kept;
    expect(await list(admin)).toEqual([second.id]);
    expect(await list(client)).toEqual([other.id]);
    for (const [browser, id] of [
      [admin, first.id],
      [admin, other.id],
      [client, second.id],
    ] as const) {
      const path = `/api/playback/kept/${id}`;
      for (const answer of [
        await browser.request("POST", `${path}/continue`),
        await browser.request("PUT", `${path}/spot`, { spot: iso(now) }),
        await browser.request("DELETE", path),
      ]) {
        expect(answer.status).toBe(404);
        expect(answer.json).toMatchObject({ _tag: "NotFound", entity: "keptShow" });
      }
    }
    expect(await list(client)).toEqual([other.id]);
  });

  it("leaves out a channel the profile no longer sees", async () => {
    const { admin, now, noGuide, pause, profile } = await setUp();
    const { id, client } = await profile();
    const { kept } = await pause(client, now - 50 * MINUTE);
    const narrowed = await admin.request("PATCH", `/api/profiles/${id}`, {
      access: { mayRecord: true, channelIds: [noGuide] },
    });
    expect(narrowed.status).toBe(200);
    expect(await list(client)).toEqual([]);
    const answer = await client.request("POST", `/api/playback/kept/${kept.id}/continue`);
    expect(answer.status).toBe(404);
  });
});

describe("a profile's limits", () => {
  it("hides what reaches further back than live TV once only some recordings are allowed", async () => {
    const { server, admin, now, noGuide, pause, profile } = await setUp();
    const { id, client } = await profile();
    const old = (await pause(client, now - 4.5 * HOUR, noGuide)).kept;
    const recent = (await pause(client, now - 40 * MINUTE)).kept;
    expect(await list(client)).toHaveLength(2);
    const narrowed = await admin.request("PATCH", `/api/profiles/${id}`, {
      access: { mayRecord: true, ownRecordingsOnly: true },
    });
    expect(narrowed.status).toBe(200);
    server.advance(HOUR);
    expect(await list(client)).toEqual([recent.id]);
    expect((await play(client, old.id)).status).toBe(404);
    expect((await play(client, recent.id)).status).toBe(200);
  });

  it("holds no channel past the profile's streams, also when loaded after a restart", async () => {
    const { server, now, noGuide, pause, profile } = await setUp();
    const { client } = await profile({ maxStreams: 1 });
    const { kept } = await pause(client, now - 40 * MINUTE);
    const live = (await play(client, { _tag: "Live", channelId: noGuide })).json as Session;
    const session = (await play(client, kept.id)).json as Session;
    await server.stop();
    const restarted = await startTestServer({}, { root: server.root });
    servers.splice(servers.indexOf(server), 1, restarted);
    const consumers = [{ id: live.id, kind: "live" }];
    Object.assign(restarted.service(Recorder), {
      streams: Effect.succeed([{ channelId: noGuide, startedAtMs: now, consumers }]),
    });
    await fetchMedia(live.playlistUrl, restarted.url);
    expect((await fetchMedia(session.playlistUrl, restarted.url)).status).toBe(200);
    const holding = await restarted.run(restarted.service(Playback).liveSessions);
    expect(holding.map((open) => open.id)).toEqual([live.id]);
  });
});

describe("going on with a kept show", () => {
  it("goes on live while the channel runs and can rewind to the spot", async () => {
    const { server, admin, now, channelId, pause } = await setUp();
    const { kept } = await pause(admin, now - 40 * MINUTE);
    Object.assign(server.service(Recorder), {
      liveWindows: Effect.succeed([{ channelId, fromMs: now - HOUR }]),
    });
    server.advance(3 * HOUR);
    const answer = await admin.request("POST", `/api/playback/kept/${kept.id}/continue`);
    expect(answer.json).toEqual({ _tag: "Live" });
    expect(await list(admin)).toEqual([]);
  });

  it("plays the kept show when the channel stopped, or began again after the spot", async () => {
    const { server, admin, now, channelId, pause } = await setUp();
    const { kept } = await pause(admin, now - 40 * MINUTE);
    const goOn = async () =>
      (await admin.request("POST", `/api/playback/kept/${kept.id}/continue`)).json;
    expect(await goOn()).toEqual({ _tag: "Kept", show: kept });
    Object.assign(server.service(Recorder), {
      liveWindows: Effect.succeed([
        { channelId, fromMs: now - 10 * MINUTE },
        { channelId, fromMs: now - 6 * HOUR, toMs: now },
      ]),
    });
    expect(await goOn()).toEqual({ _tag: "Kept", show: kept });
    expect(await list(admin)).toEqual([kept.id]);
  });

  it("plays the kept show from five minutes before the window ends", async () => {
    const { server, admin, now, channelId, pause } = await setUp();
    const { kept } = await pause(admin, now - 40 * MINUTE);
    Object.assign(server.service(Recorder), {
      liveWindows: Effect.succeed([{ channelId, fromMs: now - HOUR }]),
    });
    server.advance(3 * HOUR + 16 * MINUTE);
    const answer = await admin.request("POST", `/api/playback/kept/${kept.id}/continue`);
    expect(answer.json).toEqual({ _tag: "Kept", show: kept });
    expect(await list(admin)).toEqual([kept.id]);
  });

  it("saves the place and starts the days again, unless the setting is off by then", async () => {
    const { server, admin, now, pause } = await setUp();
    const { kept } = await pause(admin, now - 40 * MINUTE);
    const save = async (spotMs: number) => {
      const path = `/api/playback/kept/${kept.id}/spot`;
      expect((await admin.request("PUT", path, { spot: iso(spotMs) })).status).toBe(204);
      const [saved] = (await admin.request("GET", "/api/playback/kept")).json as Kept[];
      return saved!;
    };
    server.advance(2 * DAY);
    const moved = await save(now - 35 * MINUTE);
    expect(moved.spot).toBe(iso(now - 35 * MINUTE));
    expect(Date.parse(moved.keepUntil) - Date.parse(kept.keepUntil)).toBeGreaterThan(DAY);
    // A place outside the show is its nearest end.
    expect((await save(now - 5 * HOUR)).spot).toBe(kept.from);
    await admin.request("PUT", "/api/settings/live", {
      keepRunning: 1,
      keepBufferMinutes: 60,
      keepPausedDays: 0,
    });
    server.advance(DAY);
    const off = await save(now - 34 * MINUTE);
    expect(off.spot).toBe(iso(now - 34 * MINUTE));
    expect(Date.parse(off.keepUntil) - Date.parse(moved.keepUntil)).toBeLessThan(MINUTE);
  });

  it("forgets a removed one, and one whose days are over", async () => {
    const { server, admin, now, noGuide, pause } = await setUp();
    const { kept } = await pause(admin, now - 40 * MINUTE);
    const later = (await pause(admin, now - 40 * MINUTE, noGuide)).kept;
    expect((await admin.request("DELETE", `/api/playback/kept/${kept.id}`)).status).toBe(204);
    expect(await list(admin)).toEqual([later.id]);
    server.advance(8 * DAY);
    expect(await list(admin)).toEqual([]);
  });
});

describe("a kept show nobody comes back to", () => {
  const sweep = (server: TestServer) => server.run(server.service(KeptShows).dropDone);

  it("is done in its last minute, but stays while it plays", async () => {
    const { server, admin, now, pause } = await setUp();
    const { kept } = await pause(admin, now - 40 * MINUTE);
    const save = (spot: number) =>
      admin.request("PUT", `/api/playback/kept/${kept.id}/spot`, { spot: iso(spot) });
    await save(now - 22 * MINUTE);
    await sweep(server);
    expect(await list(admin)).toEqual([kept.id]);

    const session = (await play(admin, kept.id)).json as Session;
    await save(now - 20.5 * MINUTE);
    // Home no longer offers it, and what plays goes on.
    expect(await list(admin)).toEqual([]);
    await sweep(server);
    expect((await play(admin, kept.id)).status).toBe(200);
    await admin.request("DELETE", `/api/playback/sessions/${session.id}`);
  });

  it("goes once nobody plays its last minute", async () => {
    const { server, admin, now, pause } = await setUp();
    const { kept } = await pause(admin, now - 40 * MINUTE);
    const spot = { spot: iso(now - 20.5 * MINUTE) };
    await admin.request("PUT", `/api/playback/kept/${kept.id}/spot`, spot);
    await sweep(server);
    expect((await play(admin, kept.id)).status).toBe(404);
  });

  it("goes when its profile watches the channel live, not when it flips past", async () => {
    const { server, admin, now, noGuide, pause, profile } = await setUp();
    const { client } = await profile();
    Object.assign(server.service(Recorder), {
      liveWindows: Effect.succeed([{ channelId: noGuide, fromMs: now - 2 * HOUR }]),
    });
    const live = { _tag: "Live", channelId: noGuide } as const;
    // Live already when the show was paused, as in the player that paused it.
    await play(admin, live);
    server.advance(5 * MINUTE);
    const mine = (await pause(admin, now - 40 * MINUTE, noGuide)).kept;
    const theirs = (await pause(client, now - 40 * MINUTE, noGuide)).kept;
    server.advance(10 * MINUTE);
    await sweep(server);
    expect(await list(admin)).toEqual([mine.id]);

    expect((await play(admin, live)).status).toBe(200);
    server.advance(MINUTE);
    await sweep(server);
    expect(await list(admin)).toEqual([mine.id]);
    server.advance(MINUTE);
    await sweep(server);
    expect(await list(admin)).toEqual([]);
    expect(await list(client)).toEqual([theirs.id]);
  });

  it("stays when live TV no longer goes back to its place", async () => {
    const { server, admin, now, noGuide, pause } = await setUp();
    const { kept } = await pause(admin, now - 40 * MINUTE, noGuide);
    Object.assign(server.service(Recorder), {
      liveWindows: Effect.succeed([{ channelId: noGuide, fromMs: now - 10 * MINUTE }]),
    });
    await play(admin, { _tag: "Live", channelId: noGuide });
    server.advance(5 * MINUTE);
    await sweep(server);
    expect(await list(admin)).toEqual([kept.id]);
  });

  it("is named in the streams, with the time its channel runs to", async () => {
    const { server, admin, now, pause } = await setUp();
    const { kept } = await pause(admin, now - 40 * MINUTE);
    const [held] = await server.run(server.service(KeptShows).holders);
    expect(held).toMatchObject({ id: `kept:${kept.id}`, kept: { title: "The match" } });
    expect(held?.kept?.toMs).toBe(now - 20 * MINUTE);
  });
});

/** Starts playing a kept show, or live TV, on a device that takes sound as it is. */
const play = (client: Browser, what: string | { _tag: "Live"; channelId: string }) =>
  client.request("POST", "/api/playback/sessions", {
    source: typeof what === "string" ? { _tag: "Kept", keptId: what } : what,
    capabilities: {
      video: [],
      audio: ["aac"],
      audioPassthrough: [],
      hdr: false,
      canDeinterlace: true,
    },
    quality: { _tag: "Auto" },
  });
interface Session {
  readonly id: string;
  readonly playlistUrl: string;
  readonly startAt?: string;
}
const pieces = (body: string) =>
  body.split("\n").filter((line) => line.startsWith("../../seg/")).length;

describe("playing a kept show", () => {
  it("lists the show's pieces past the rewind window, from the saved spot, and ends", async () => {
    const { server, admin, now, pause } = await setUp();
    const { kept } = await pause(admin, now - 40 * MINUTE);
    server.advance(DAY);
    const first = await play(admin, kept.id);
    expect(first.status).toBe(200);
    const session = first.json as Session;
    expect(session.startAt).toBe(kept.spot);
    const media = await fetchMedia(session.playlistUrl, server.url);
    expect(media.status).toBe(200);
    // From 90 to 20 minutes ago, in one-minute pieces.
    expect(pieces(media.body)).toBe(70);
    expect(media.body).toContain("#EXT-X-ENDLIST");

    const spot = iso(now - 30 * MINUTE);
    await admin.request("PUT", `/api/playback/kept/${kept.id}/spot`, { spot });
    expect(((await play(admin, kept.id)).json as Session).startAt).toBe(spot);
  });

  it("stays open while the show still runs, though no stream can be held", async () => {
    // The channel has no stream at all, as when every stream is in use.
    const { server, admin, now, noGuide, pause } = await setUp();
    const { kept } = await pause(admin, now - 40 * MINUTE, noGuide);
    const answer = await play(admin, kept.id);
    expect(answer.status).toBe(200);
    const media = await fetchMedia((answer.json as Session).playlistUrl, server.url);
    expect(pieces(media.body)).toBe(100);
    expect(media.body).not.toContain("#EXT-X-ENDLIST");
  });

  it("plays on over a stretch that is missing", async () => {
    const { server, admin, now, channelId, pause } = await setUp();
    const { kept } = await pause(admin, now - 60 * MINUTE);
    await cut(server, channelId, now - 45 * MINUTE, now - 40 * MINUTE);
    const session = (await play(admin, kept.id)).json as Session;
    const { body } = await fetchMedia(session.playlistUrl, server.url);
    expect(pieces(body)).toBe(65);
    expect(body.match(/#EXT-X-DISCONTINUITY\n/g)).toHaveLength(1);
  });

  it("plays for a profile limited to its own recordings, and only for its owner", async () => {
    const { server, admin, now, pause, profile } = await setUp();
    const { client } = await profile({ ownRecordingsOnly: true });
    const { kept } = await pause(client, now - 40 * MINUTE);
    server.advance(DAY);
    const session = await play(client, kept.id);
    expect(session.status).toBe(200);
    const { body } = await fetchMedia((session.json as Session).playlistUrl, server.url);
    expect(pieces(body)).toBe(70);
    const other = await play(admin, kept.id);
    expect(other.status).toBe(404);
    expect(other.json).toMatchObject({ _tag: "NotFound", entity: "keptShow" });
  });

  it("plays on after a restart, until the show is no longer kept", async () => {
    const { server, admin, now, pause } = await setUp();
    const { kept } = await pause(admin, now - 40 * MINUTE);
    const session = (await play(admin, kept.id)).json as Session;
    await server.stop();
    const restarted = await startTestServer({}, { root: server.root });
    servers.splice(servers.indexOf(server), 1, restarted);
    expect(pieces((await fetchMedia(session.playlistUrl, restarted.url)).body)).toBe(70);
    await restarted.run(deleteKept(restarted.db.write, kept.id));
    const client = new Browser(restarted.url);
    for (const [name, value] of admin.cookies) client.cookies.set(name, value);
    const updated = await client.request("PATCH", `/api/playback/sessions/${session.id}`, {});
    expect(updated.status).toBe(404);
  });
});
