/**
 * Profiles limited to sources, through the real HTTP server: they see the channels their sources
 * carry, those added later included, plus the channels picked for them, and nothing else.
 */
import { eq, inArray } from "drizzle-orm";
import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startFakeSource, type RunningFakeSource } from "@slipstream/fake-source";
import { seed } from "../../../scripts/dev-seed.ts";
import {
  channelStreams,
  recordingOwners,
  recordings,
  sources,
  sourceStreams,
  users,
} from "../src/db/schema.ts";
import { Browser, startTestServer, type TestServer } from "./harness.ts";

const password = "correct horse battery staple";
/** The second source: the fake one's twin, which carries what `moveTo` gives it. */
const other = "other-source";

interface Channel {
  readonly id: string;
  readonly name: string;
}

let server: TestServer;
let fake: RunningFakeSource & { close(): Promise<void> };
let admin: Browser;
let channels: Array<Channel>;
let news: Channel;
let f1: Channel;
let third: Channel;
let first: string;

/** Makes a source carry a channel. */
const moveTo = (channel: Channel, sourceId: string) =>
  server.run(
    Effect.gen(function* () {
      const links = yield* server.db.read
        .select({ id: channelStreams.sourceStreamId })
        .from(channelStreams)
        .where(eq(channelStreams.channelId, channel.id));
      yield* server.db.write
        .update(sourceStreams)
        .set({ sourceId })
        .where(
          inArray(
            sourceStreams.id,
            links.map((link) => link.id),
          ),
        );
    }).pipe(Effect.orDie),
  );

beforeAll(async () => {
  [server, fake] = await Promise.all([startTestServer(), startFakeSource()]);
  await seed({
    serverUrl: server.url,
    sourceUrl: fake.url,
    admin: { username: "admin", password },
  });
  admin = new Browser(server.url);
  await admin.request("POST", "/api/auth/login", { username: "admin", password });
  channels = (await admin.request("GET", "/api/channels")).json as Array<Channel>;
  news = channels.find((channel) => channel.name === "Nachrichten 24")!;
  f1 = channels.find((channel) => channel.name === "Sportkanal F1 HD")!;
  third = channels.find((channel) => channel.id !== news.id && channel.id !== f1.id)!;
  await server.run(
    Effect.gen(function* () {
      const [row] = yield* server.db.read.select().from(sources);
      first = row!.id;
      yield* server.db.write.insert(sources).values({ ...row!, id: other, name: "Other" });
    }).pipe(Effect.orDie),
  );
  await moveTo(news, other);
});

afterAll(async () => {
  await Promise.all([server?.close(), fake?.close()]);
});

const profile = async (username: string, access: Record<string, unknown>) => {
  const created = await admin.request("POST", "/api/profiles", {
    displayName: username,
    avatarTone: "teal",
    login: { username, password: `${username} password 1` },
    access,
  });
  expect(created.status).toBe(200);
  const browser = new Browser(server.url);
  await browser.request("POST", "/api/auth/login", {
    username,
    password: `${username} password 1`,
  });
  return { browser, id: (created.json as { id: string }).id };
};

const seen = async (browser: Browser) =>
  ((await browser.request("GET", "/api/channels")).json as Array<Channel>)
    .map((channel) => channel.id)
    .toSorted();

/** The channels with programmes in the next day of the guide. */
const inGuide = async (browser: Browser) => {
  const from = new Date();
  const to = new Date(from.getTime() + 24 * 3_600_000);
  const guide = (
    await browser.request("GET", `/api/guide?from=${from.toISOString()}&to=${to.toISOString()}`)
  ).json as Array<{ id: string; channelId: string; title: string; start: string }>;
  return { ids: [...new Set(guide.map((entry) => entry.channelId))].toSorted(), guide };
};

const accessOf = async (id: string) =>
  (
    (await admin.request("GET", "/api/profiles")).json as Array<{ id: string; access: unknown }>
  ).find((row) => row.id === id)?.access;

const library = async (browser: Browser) =>
  ((await browser.request("GET", "/api/recordings")).json as Array<{ id: string }>).map(
    (row) => row.id,
  );

describe("a profile limited to sources", () => {
  it("sees its sources' channels, plus the ones picked, and nothing else", async () => {
    const { browser, id } = await profile("mia", { sourceIds: [other], mayRecord: true });
    expect(await seen(browser)).toEqual([news.id]);
    const everything = await inGuide(admin);
    expect((await inGuide(browser)).ids).toEqual([news.id]);
    const onF1 = everything.guide.find((entry) => entry.channelId === f1.id)!;
    expect((await browser.request("GET", `/api/guide/programmes/${onF1.id}`)).status).toBe(404);
    const live = await browser.request("POST", "/api/playback/sessions", {
      source: { _tag: "Live", channelId: f1.id },
      capabilities: {
        video: [],
        audio: [],
        audioPassthrough: [],
        hdr: false,
        canDeinterlace: true,
      },
      quality: { _tag: "Auto" },
    });
    expect(live.status).toBe(404);

    const both = { sourceIds: [other], channelIds: [f1.id], mayRecord: true };
    expect((await admin.request("PATCH", `/api/profiles/${id}`, { access: both })).status).toBe(
      200,
    );
    expect(await seen(browser)).toEqual([f1.id, news.id].toSorted());
    // A channel the source gets later counts at once.
    await moveTo(third, other);
    expect(await seen(browser)).toEqual([f1.id, news.id, third.id].toSorted());
  });

  it("keeps the limit when an app that doesn't know sources saves, and lifts it on request", async () => {
    const { browser, id } = await profile("ole", { sourceIds: [other], mayRecord: true });
    const save = (access: Record<string, unknown>) =>
      admin.request("PATCH", `/api/profiles/${id}`, { access });
    await save({ mayRecord: false });
    expect(await accessOf(id)).toEqual({ sourceIds: [other], mayRecord: false });
    await save({ sourceIds: [], mayRecord: false });
    expect(await accessOf(id)).toEqual({ mayRecord: false });
    expect(await seen(browser)).toHaveLength(channels.length);
    expect((await save({ sourceIds: ["nope"], mayRecord: true })).json).toMatchObject({
      problems: [{ path: "access.sourceIds.0", code: "unknownSource" }],
    });
  });

  it("records a series only on the channels its sources carry", async () => {
    const { browser, id } = await profile("pia", { sourceIds: [other], mayRecord: true });
    const soon = Date.now() + 3_600_000;
    const { guide } = await inGuide(admin);
    const upcoming = guide.find(
      (entry) => entry.channelId === news.id && Date.parse(entry.start) > soon,
    )!;
    const series = (channel: Channel, title: string) =>
      browser.request("POST", "/api/rules", {
        name: title,
        enabled: true,
        matcher: {
          channels: [channel.id],
          title: [{ _tag: "IsExactly", values: [title] }],
          categories: [],
          weekdays: [],
        },
        padding: { beforeMinutes: 0, afterMinutes: 0 },
        retention: { _tag: "KeepAll" },
        skipRepeats: false,
      });
    const planned = async () =>
      (
        (await admin.request("GET", "/api/recordings")).json as Array<{
          state: string;
          ownerIds: ReadonlyArray<string>;
        }>
      ).filter((row) => row.state === "scheduled" && row.ownerIds.includes(id)).length;
    expect((await series(f1, "Anything")).status).toBe(403);
    expect((await series(news, upcoming.title)).status).toBe(200);
    expect(await planned()).toBeGreaterThan(0);

    // The channel leaves the source: the series stops with the next plan.
    await moveTo(news, first);
    await admin.request("POST", "/api/rules", {
      name: "Plans again",
      enabled: true,
      matcher: {
        channels: [],
        title: [{ _tag: "IsExactly", values: ["Not in the guide"] }],
        categories: [],
        weekdays: [],
      },
      padding: { beforeMinutes: 0, afterMinutes: 0 },
      retention: { _tag: "KeepAll" },
      skipRepeats: false,
    });
    expect(await planned()).toBe(0);
    await moveTo(news, other);
  });

  it("keeps its own recording when the source drops the channel, and shows nobody else's", async () => {
    const mine = await profile("kai", { sourceIds: [other], mayRecord: true });
    const others = await profile("lea", { sourceIds: [other], mayRecord: true });
    const start = Date.now() - 7_200_000;
    await server.run(
      Effect.gen(function* () {
        for (const [id, userId] of [
          ["kept-one", mine.id],
          ["kept-two", others.id],
        ] as const) {
          yield* server.db.write.insert(recordings).values({
            id,
            channelId: news.id,
            start,
            end: start + 3_600_000,
            title: id,
            categories: [],
            repeat: false,
            live: false,
            paddingBeforeMinutes: 0,
            paddingAfterMinutes: 0,
            state: "completed",
            problems: [],
            protected: false,
            createdAt: start,
          });
          yield* server.db.write
            .insert(recordingOwners)
            .values({ recordingId: id, userId, addedAt: start });
        }
      }).pipe(Effect.orDie),
    );
    expect(await library(mine.browser)).toContain("kept-one");
    expect(await library(others.browser)).toContain("kept-one");
    expect((await admin.request("DELETE", `/api/channels/${news.id}`)).status).toBeLessThan(300);
    expect(await library(mine.browser)).toEqual(["kept-one"]);
    expect(await library(others.browser)).toEqual(["kept-two"]);
    expect((await mine.browser.request("GET", "/api/recordings/kept-two")).status).toBe(404);
    expect(await seen(mine.browser)).not.toContain(news.id);
  });

  it("sees nothing more when its source is deleted", async () => {
    const { browser, id } = await profile("ben", { sourceIds: [other], mayRecord: true });
    expect((await admin.request("DELETE", `/api/sources/${other}`)).status).toBeLessThan(300);
    expect(await seen(browser)).toEqual([]);
    const [row] = await server.run(
      server.db.read.select().from(users).where(eq(users.id, id)).pipe(Effect.orDie),
    );
    expect(row?.access?.sourceIds).toEqual([other]);
    // Its other settings can still be saved.
    const saved = await admin.request("PATCH", `/api/profiles/${id}`, {
      access: { sourceIds: [other], mayRecord: false },
    });
    expect(saved.status).toBe(200);
  });
});
