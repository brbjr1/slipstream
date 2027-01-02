/**
 * Who is playing a recording right now, for the admins' "Right now" page: read from the stored
 * playback sessions and the positions players save, so a restart forgets nobody.
 */
import { eq } from "drizzle-orm";
import { Effect } from "effect";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { User } from "@slipstream/domain";
import { Playback } from "../src/playback/service.ts";
import { playbackSessions, playbackStates } from "../src/db/schema.ts";
import { PLAYING_MILLIS } from "../src/streams/service.ts";
import { Browser, startTestServer, type TestServer } from "./harness.ts";

const password = "correct horse battery staple";
const capabilities = {
  video: [],
  audio: ["aac"],
  audioPassthrough: [],
  hdr: false,
  canDeinterlace: true,
};

let server: TestServer;
let admin: Browser;
let kim: { browser: Browser; id: string };
let adminId: string;
let channelId: string;
let recordingId: string;

beforeAll(async () => {
  server = await startTestServer();
  admin = new Browser(server.url);
  await admin.request("POST", "/api/auth/setup", {
    username: "admin",
    displayName: "Admin",
    password,
  });
  adminId = ((await admin.request("GET", "/api/profiles/me")).json as { id: string }).id;
  const created = await admin.request("POST", "/api/profiles", {
    displayName: "Kim",
    avatarTone: "teal",
    login: { username: "kim", password },
  });
  const browser = new Browser(server.url);
  await browser.request("POST", "/api/auth/login", { username: "kim", password });
  kim = { browser, id: (created.json as { id: string }).id };
  const channel = await admin.request("POST", "/api/channels", {
    name: "Sport",
    favourite: false,
    hidden: false,
  });
  channelId = (channel.json as { id: string }).id;
  const recording = await admin.request("POST", "/api/recordings", {
    _tag: "Manual",
    channelId,
    range: {
      start: new Date(Date.now() - 60_000).toISOString(),
      end: new Date(Date.now() + 3_600_000).toISOString(),
    },
    title: "Big race",
  });
  recordingId = (recording.json as { id: string }).id;
});

afterAll(() => server?.close());

beforeEach(() =>
  server.run(
    Effect.andThen(
      server.db.write.delete(playbackSessions),
      server.db.write.delete(playbackStates),
    ).pipe(Effect.orDie),
  ),
);

const play = async (browser: Browser, source: unknown) => {
  const created = await browser.request("POST", "/api/playback/sessions", {
    source,
    capabilities,
    quality: { _tag: "Auto" },
  });
  expect(created.status).toBe(200);
  return (created.json as { id: string }).id;
};

const startedAgo = (id: string, millis: number) =>
  server.run(
    server.db.write
      .update(playbackSessions)
      .set({ createdAt: Date.now() - millis })
      .where(eq(playbackSessions.id, id))
      .pipe(Effect.orDie),
  );

const viewers = async (browser = admin) => {
  const answer = await browser.request("GET", "/api/streams/recordings");
  expect(answer.status).toBe(200);
  return answer.json as Array<Record<string, unknown>>;
};

const conversions = async () =>
  ((await admin.request("GET", "/api/streams/conversions")).json as { streams: unknown }).streams;

describe("who is playing a recording", () => {
  it("is shown to an admin", async () => {
    const id = await play(kim.browser, { _tag: "Recording", recordingId });
    await server.run(
      server.db.write
        .update(playbackSessions)
        .set({ deviceName: "Kitchen Shield" })
        .where(eq(playbackSessions.id, id))
        .pipe(Effect.orDie),
    );
    const [viewer, ...more] = await viewers();
    expect(more).toEqual([]);
    expect(viewer).toMatchObject({
      playbackSessionId: id,
      recordingId,
      title: "Big race",
      userId: kim.id,
      deviceName: "Kitchen Shield",
    });
    expect(Math.abs(Date.parse(viewer?.["since"] as string) - Date.now())).toBeLessThan(10_000);
  });

  it("keeps someone whose player saves its position, and nobody else after 2 minutes", async () => {
    const id = await play(kim.browser, { _tag: "Recording", recordingId });
    await startedAgo(id, 10 * 60_000);
    expect(PLAYING_MILLIS).toBe(120_000);
    expect(await viewers()).toEqual([]);

    const saved = await kim.browser.request("PUT", "/api/playback/state", {
      target: { _tag: "Recording", recordingId },
      positionMillis: 60_000,
      watched: false,
    });
    expect(saved.status).toBe(200);
    expect(await viewers()).toMatchObject([{ userId: kim.id }]);

    // Someone else's position says nothing about Kim's player.
    await server.run(
      server.db.write.update(playbackStates).set({ userId: adminId }).pipe(Effect.orDie),
    );
    expect(await viewers()).toEqual([]);
  });

  it("doesn't take a watched mark for playing", async () => {
    const id = await play(kim.browser, { _tag: "Recording", recordingId });
    await startedAgo(id, 10 * 60_000);
    for (const watched of [true, false]) {
      const marked = await kim.browser.request("PUT", "/api/playback/state/recordings", {
        recordingIds: [recordingId],
        watched,
      });
      expect(marked.status).toBeLessThan(300);
      expect(await viewers()).toEqual([]);
    }
  });

  it("says how it is sent only on the word of its own player", async () => {
    const id = await play(kim.browser, { _tag: "Recording", recordingId });
    const playback = server.service(Playback);
    await server.run(playback.sent(id, adminId));
    expect(await conversions()).toEqual([]);
    await server.run(playback.sent(id, kim.id));
    expect(await conversions()).toEqual([{ playbackSessionId: id, soundConverted: false }]);
    await server.run(playback.endSession({ id: kim.id } as User, id));
    expect(await conversions()).toEqual([]);
  });

  it("leaves live viewers out", async () => {
    const id = await play(kim.browser, { _tag: "Recording", recordingId });
    // The stored row is what counts; starting live without a source would wait for its video.
    await server.run(
      server.db.write
        .update(playbackSessions)
        .set({ request: { source: { _tag: "Live", channelId } } })
        .where(eq(playbackSessions.id, id))
        .pipe(Effect.orDie),
    );
    expect(await viewers()).toEqual([]);
  });

  it("has one line for a person who plays a recording twice", async () => {
    const first = await play(kim.browser, { _tag: "Recording", recordingId });
    await startedAgo(first, 60_000);
    await play(kim.browser, { _tag: "Recording", recordingId });
    await play(admin, { _tag: "Recording", recordingId });
    const shown = await viewers();
    expect(shown).toHaveLength(2);
    expect(new Set(shown.map((viewer) => viewer["userId"]))).toEqual(new Set([adminId, kim.id]));
    const since = shown.find((viewer) => viewer["userId"] === kim.id)?.["since"] as string;
    expect(Date.now() - Date.parse(since)).toBeLessThan(30_000);
  });

  it("is kept from everyone who is no admin", async () => {
    const invite = await admin.request("POST", "/api/guests/invites", {
      name: "gus",
      access: { channelIds: [channelId], mayRecord: false },
      expiry: "sevenDays",
    });
    const guest = new Browser(server.url);
    const accepted = await guest.request("POST", "/api/invites/accept", {
      token: new URL((invite.json as { url: string }).url).searchParams.get("token") ?? "",
      username: "gus",
      password,
    });
    expect(accepted.status).toBe(200);
    for (const browser of [kim.browser, guest]) {
      expect((await browser.request("GET", "/api/streams/recordings")).status).toBe(403);
      expect((await browser.request("GET", "/api/streams/kept-ready")).status).toBe(403);
      expect((await browser.request("GET", "/api/streams/conversions")).status).toBe(403);
    }
  });

  it("is still known after a restart", async () => {
    await play(kim.browser, { _tag: "Recording", recordingId });
    await server.stop();
    const { cookies } = admin;
    server = await startTestServer({}, { root: server.root });
    const again = new Browser(server.url);
    for (const [name, value] of cookies) again.cookies.set(name, value);
    expect(await viewers(again)).toMatchObject([{ userId: kim.id, title: "Big race" }]);
  });
});
