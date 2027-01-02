/**
 * Profiles limited to channel groups, or kept from some, through the real HTTP server. Groups go
 * by name over all sources, and a channel's group is its first stream's, as the guide shows it.
 */
import { asc, eq } from "drizzle-orm";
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
} from "../src/db/schema.ts";
import { Browser, startTestServer, type TestServer } from "./harness.ts";

const password = "correct horse battery staple";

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
let rest: Array<string>;

/** Puts a channel in a group: its first stream's, the later ones say something else. */
const group = (channel: Channel, name: string) =>
  server.run(
    Effect.gen(function* () {
      const links = yield* server.db.read
        .select({ id: channelStreams.sourceStreamId })
        .from(channelStreams)
        .where(eq(channelStreams.channelId, channel.id))
        .orderBy(asc(channelStreams.priority));
      for (const [index, link] of links.entries()) {
        yield* server.db.write
          .update(sourceStreams)
          .set({ group: index === 0 ? name : "Spare" })
          .where(eq(sourceStreams.id, link.id));
      }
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
  rest = channels.map((channel) => channel.id).filter((id) => id !== news.id);
  first = (
    await server.run(server.db.read.select({ id: sources.id }).from(sources).pipe(Effect.orDie))
  )[0]!.id;
  for (const channel of channels) await group(channel, "Everything else");
  await group(news, "Adult");
  await group(f1, "Kids");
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

const save = (id: string, access: Record<string, unknown>) =>
  admin.request("PATCH", `/api/profiles/${id}`, { access });

const watch = (browser: Browser, channel: Channel) =>
  browser.request("POST", "/api/playback/sessions", {
    source: { _tag: "Live", channelId: channel.id },
    capabilities: {
      video: [],
      audio: [],
      audioPassthrough: [],
      hdr: false,
      canDeinterlace: true,
    },
    quality: { _tag: "Auto" },
  });

describe("a profile with channel groups", () => {
  it("sees the picked groups, channels and sources together, and nothing else", async () => {
    const { browser, id } = await profile("mia", { groups: ["Kids"], mayRecord: true });
    expect(await seen(browser)).toEqual([f1.id]);
    await save(id, { groups: ["Kids"], channelIds: [third.id], mayRecord: true });
    expect(await seen(browser)).toEqual([f1.id, third.id].toSorted());
    await save(id, { groups: ["Kids"], sourceIds: [first], mayRecord: true });
    expect(await seen(browser)).toHaveLength(channels.length);
    // A group nothing is in: no channel, not every channel.
    await save(id, { groups: ["Nobody"], sourceIds: [], mayRecord: true });
    expect(await seen(browser)).toEqual([]);
  });

  it("sees everything but the groups left out", async () => {
    const { browser } = await profile("ole", { exceptGroups: ["Adult"], mayRecord: true });
    expect(await seen(browser)).toEqual(rest.toSorted());
    const everything = await inGuide(admin);
    expect(everything.ids).toContain(news.id);
    expect((await inGuide(browser)).ids).toEqual(everything.ids.filter((id) => id !== news.id));
    const onNews = everything.guide.find((entry) => entry.channelId === news.id)!;
    expect((await browser.request("GET", `/api/guide/programmes/${onNews.id}`)).status).toBe(404);
    expect((await watch(browser, news)).status).toBe(404);
  });

  it("leaves a group out whatever else is picked", async () => {
    const { browser, id } = await profile("pia", {
      channelIds: [news.id, f1.id],
      exceptGroups: ["Adult"],
      mayRecord: true,
    });
    expect(await seen(browser)).toEqual([f1.id]);
    await save(id, { sourceIds: [first], channelIds: [news.id], mayRecord: true });
    expect(await seen(browser)).toEqual(rest.toSorted());
  });

  it("follows a channel that changes its group", async () => {
    const { browser } = await profile("kai", { exceptGroups: ["Adult"], mayRecord: true });
    await group(third, "Adult");
    expect(await seen(browser)).not.toContain(third.id);
    await group(third, "Everything else");
    expect(await seen(browser)).toContain(third.id);
  });

  it("keeps the groups when an app that doesn't know them saves, and lifts them on request", async () => {
    const { browser, id } = await profile("lea", { exceptGroups: ["Adult"], mayRecord: true });
    await save(id, { sourceIds: [], mayRecord: false });
    expect(await accessOf(id)).toEqual({ exceptGroups: ["Adult"], mayRecord: false });
    await save(id, { groups: [], exceptGroups: [], mayRecord: false });
    expect(await accessOf(id)).toEqual({ mayRecord: false });
    expect(await seen(browser)).toHaveLength(channels.length);
  });

  it("tells nobody but an admin which groups they are kept from", async () => {
    const access = { groups: ["Kids"], exceptGroups: ["Adult"], mayRecord: true };
    const { browser, id } = await profile("liv", access);
    const answers = [
      await browser.request("GET", "/api/profiles/me"),
      await browser.request("GET", "/api/profiles"),
      await browser.request("PATCH", `/api/profiles/${id}`, { avatarTone: "amber" }),
    ];
    for (const answer of answers) {
      expect(answer.status).toBe(200);
      expect(answer.text).toContain("Kids");
      expect(answer.text).not.toContain("Adult");
    }
    expect(await accessOf(id)).toEqual(access);

    const invite = await admin.request("POST", "/api/guests/invites", {
      name: "Gast",
      access,
      expiry: "sevenDays",
    });
    expect(invite.status).toBe(200);
    expect(invite.text).toContain("Adult");
    const token = new URL((invite.json as { url: string }).url).searchParams.get("token");
    const shown = await new Browser(server.url).request("POST", "/api/invites/lookup", { token });
    expect(shown.status).toBe(200);
    expect(shown.text).toContain("Kids");
    expect(shown.text).not.toContain("Adult");
  });

  it("never limits an admin", async () => {
    const { browser, id } = await profile("ben", { exceptGroups: ["Adult"], mayRecord: true });
    expect((await admin.request("PATCH", `/api/profiles/${id}`, { role: "admin" })).status).toBe(
      200,
    );
    expect(await seen(browser)).toHaveLength(channels.length);
  });

  it("records a series on any channel, but never in a group left out", async () => {
    const { browser, id } = await profile("ida", { exceptGroups: ["Adult"], mayRecord: true });
    const soon = Date.now() + 3_600_000;
    const { guide } = await inGuide(admin);
    const next = (channel: Channel) =>
      guide.find((entry) => entry.channelId === channel.id && Date.parse(entry.start) > soon)!
        .title;
    const series = (who: Browser, picked: ReadonlyArray<string>) =>
      who.request("POST", "/api/rules", {
        name: "Both",
        enabled: true,
        matcher: {
          channels: picked,
          title: [{ _tag: "IsExactly", values: [next(news), next(f1)] }],
          categories: [],
          weekdays: [],
        },
        padding: { beforeMinutes: 0, afterMinutes: 0 },
        retention: { _tag: "KeepAll" },
        skipRepeats: false,
      });
    expect((await series(browser, [news.id])).status).toBe(403);
    expect((await series(browser, [])).status).toBe(200);
    const planned = (
      (await admin.request("GET", "/api/recordings")).json as Array<{
        channelId: string;
        ownerIds: ReadonlyArray<string>;
      }>
    ).filter((row) => row.ownerIds.includes(id));
    expect(planned.length).toBeGreaterThan(0);
    expect(planned.map((row) => row.channelId)).not.toContain(news.id);
    // Limited to a group, "any channel" stays refused, as with sources.
    const limited = await profile("kim", { groups: ["Kids"], mayRecord: true });
    expect((await series(limited.browser, [])).status).toBe(403);
  });

  it("takes a group left out from the schedule at once", async () => {
    const { browser, id } = await profile("uwe", { mayRecord: true });
    const soon = Date.now() + 3_600_000;
    const { guide } = await inGuide(admin);
    const next = guide.find(
      (entry) => entry.channelId === news.id && Date.parse(entry.start) > soon,
    )!;
    const made = await browser.request("POST", "/api/rules", {
      name: next.title,
      enabled: true,
      matcher: {
        channels: [news.id],
        title: [{ _tag: "IsExactly", values: [next.title] }],
        categories: [],
        weekdays: [],
      },
      padding: { beforeMinutes: 0, afterMinutes: 0 },
      retention: { _tag: "KeepAll" },
      skipRepeats: false,
    });
    expect(made.status).toBe(200);
    const planned = async () =>
      (
        (await admin.request("GET", "/api/recordings")).json as Array<{
          channelId: string;
          state: string;
          ownerIds: ReadonlyArray<string>;
        }>
      ).filter((row) => row.state === "scheduled" && row.ownerIds.includes(id)).length;
    expect(await planned()).toBeGreaterThan(0);
    await save(id, { exceptGroups: ["Adult"], mayRecord: true });
    expect(await planned()).toBe(0);
  });

  it("keeps its own recording when the channel goes, and shows nobody else's", async () => {
    const mine = await profile("eva", { exceptGroups: ["Adult"], mayRecord: true });
    const picks = await profile("tim", {
      channelIds: [third.id],
      exceptGroups: ["Adult"],
      mayRecord: true,
    });
    const others = await profile("jan", { exceptGroups: ["Adult"], mayRecord: true });
    const start = Date.now() - 7_200_000;
    await server.run(
      Effect.gen(function* () {
        for (const [id, userId] of [
          ["kept-one", mine.id],
          ["kept-two", others.id],
        ] as const) {
          yield* server.db.write.insert(recordings).values({
            id,
            channelId: third.id,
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
    expect(await library(mine.browser)).toEqual(expect.arrayContaining(["kept-one", "kept-two"]));
    await group(third, "Adult");
    expect(await library(mine.browser)).not.toContain("kept-one");
    // Nobody can tell the group of a channel without streams: still left out, also if picked.
    expect(await library(picks.browser)).toEqual([]);
    expect((await admin.request("DELETE", `/api/channels/${third.id}`)).status).toBeLessThan(300);
    const left = await library(mine.browser);
    expect(left).toContain("kept-one");
    expect(left).not.toContain("kept-two");
    expect(await library(picks.browser)).toEqual([]);
  });
});
