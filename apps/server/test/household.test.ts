/**
 * The household groups through the real HTTP server, against a guide from
 * `@slipstream/fake-source`: household profiles with PINs and profile switching (browser and
 * household TV), guests by invite with their access enforced in the services, recording settings
 * and the default extra time, per-profile record options, artwork, collection and rule previews,
 * and the stream budget.
 */
import { Effect, Layer, Redacted } from "effect";
import { FetchHttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient, HttpApiMiddleware } from "effect/http-api";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Authentication, SlipstreamApi } from "@slipstream/api";
import { startFakeSource, type RunningFakeSource } from "@slipstream/fake-source";
import { Browser, startTestServer, type TestServer } from "./harness.ts";

let server: TestServer;
let fake: RunningFakeSource & { close(): Promise<void> };
let admin: Browser;
let adminId: string;
const password = "correct horse battery staple";

interface Channel {
  readonly id: string;
  readonly name: string;
}
interface Programme {
  readonly id: string;
  readonly channelId: string;
  readonly start: string;
  readonly end: string;
  readonly title: string;
  readonly categories: ReadonlyArray<string>;
}

let sourceId: string;
let news: Channel;
let f1: Channel;
/** An upcoming news programme, far enough ahead that recording it starts no capture. */
let upcoming: Programme;

beforeAll(async () => {
  [server, fake] = await Promise.all([startTestServer(), startFakeSource()]);
  admin = new Browser(server.url);
  const setup = await admin.request("POST", "/api/auth/setup", {
    username: "admin",
    displayName: "Admin",
    password,
  });
  adminId = (setup.json as { user: { id: string } }).user.id;
  const source = await admin.request("POST", "/api/sources", {
    name: "Fake",
    config: {
      _tag: "M3u",
      playlistUrl: `${fake.url}/playlist.m3u`,
      guideUrl: `${fake.url}/epg.xml`,
    },
    refreshIntervalMinutes: 60,
    headers: {},
    guideCleanup: { removeDuplicates: true, rewrites: [] },
    enabled: true,
  });
  sourceId = (source.json as { id: string }).id;
  await admin.request("POST", `/api/sources/${sourceId}/refresh`);
  const channels = (await admin.request("GET", "/api/channels")).json as Array<Channel>;
  news = channels.find((channel) => channel.name === "Nachrichten 24")!;
  f1 = channels.find((channel) => channel.name === "Sportkanal F1 HD")!;
  const from = new Date();
  const to = new Date(from.getTime() + 8 * 3_600_000);
  const guide = (
    await admin.request(
      "GET",
      `/api/guide?from=${from.toISOString()}&to=${to.toISOString()}&channels=${news.id}`,
    )
  ).json as Array<Programme>;
  upcoming = guide.find(
    (programme) =>
      programme.categories.includes("Nachrichten") &&
      Date.parse(programme.start) > Date.now() + 40 * 60_000,
  )!;
});

afterAll(async () => {
  await Promise.all([server?.close(), fake?.close()]);
});

const signIn = async (username: string, secret: string) => {
  const browser = new Browser(server.url);
  await browser.request("POST", "/api/auth/login", { username, password: secret });
  return browser;
};

/** A client that signs every request with a bearer token, like the TV app. */
const bearer = (token: string) => {
  const client = new Browser(server.url);
  return (method: string, path: string, body?: unknown) =>
    client.request(method, path, body, { authorization: `Bearer ${token}` });
};

/** The ids of the recordings `who` sees in the library. */
const listed = async (who: Browser) =>
  ((await who.request("GET", "/api/recordings")).json as Array<{ id: string }>).map(
    (entry) => entry.id,
  );

/** Asks for a sign-in code as a new device; `token` collects it once approved. */
const newDevice = async (name: string) => {
  const device = new Browser(server.url);
  const { deviceCode, userCode } = (
    await device.request("POST", "/api/auth/device-code", { name, kind: "tv" })
  ).json as { deviceCode: string; userCode: string };
  const token = async () => {
    const login = await device.request("POST", "/api/auth/device-code/token", { deviceCode });
    return (login.json as { token: string }).token;
  };
  return { userCode, token };
};

let miaId: string;

describe("household profiles", () => {
  it("keeps the guide filters a person picks, and forgets them again", async () => {
    const guideFilters = { groups: ["Sports", "News"], all: "groups" };
    const save = (value: unknown) =>
      admin.request("PATCH", `/api/profiles/${adminId}`, { guideFilters: value });
    const mine = async () => (await admin.request("GET", "/api/profiles/me")).json;
    expect(await mine()).not.toHaveProperty("guideFilters");
    expect((await save(guideFilters)).status).toBe(200);
    expect(await mine()).toMatchObject({ guideFilters });
    // Another change leaves them alone.
    await admin.request("PATCH", `/api/profiles/${adminId}`, { displayName: "Admin" });
    expect(await mine()).toMatchObject({ guideFilters });
    expect((await save({ groups: "Sports", all: "every" })).status).toBeGreaterThanOrEqual(400);
    await save(null);
    expect(await mine()).not.toHaveProperty("guideFilters");
  });

  it("lets admins add profiles and checks what they send", async () => {
    const created = await admin.request("POST", "/api/profiles", {
      displayName: "Mia",
      avatarTone: "rose",
      access: { channelIds: [news.id], mayRecord: false },
    });
    expect(created.status).toBe(200);
    expect(created.json).toMatchObject({
      displayName: "Mia",
      role: "user",
      kind: "household",
      avatarTone: "rose",
      hasPin: false,
      access: { channelIds: [news.id], mayRecord: false },
    });
    miaId = (created.json as { id: string }).id;

    const lockedOut = await admin.request("POST", "/api/profiles", {
      displayName: "Papa",
      avatarTone: "blue",
      role: "admin",
    });
    expect(lockedOut.status).toBe(422);
    expect(lockedOut.json).toMatchObject({ problems: [{ path: "pin", code: "requiredForAdmin" }] });

    const unknown = await admin.request("POST", "/api/profiles", {
      displayName: "Ghost",
      avatarTone: "teal",
      access: { channelIds: ["nope"], mayRecord: true },
    });
    expect(unknown.json).toMatchObject({
      problems: [{ path: "access.channelIds.0", code: "unknownChannel" }],
    });

    const list = (await admin.request("GET", "/api/profiles")).json as Array<{ id: string }>;
    expect(list.map((profile) => profile.id)).toEqual([adminId, miaId]);
    expect((await admin.request("GET", "/api/profiles/me")).json).toMatchObject({
      id: adminId,
      role: "admin",
      access: { mayRecord: true },
    });
  });

  it("keeps the last admin", async () => {
    const demote = await admin.request("PATCH", `/api/profiles/${adminId}`, { role: "user" });
    expect(demote.status).toBe(409);
    expect(demote.json).toMatchObject({ _tag: "Conflict", code: "lastAdmin" });
  });

  it("switches an admin's browser to a profile with its PIN, which cannot go on from there", async () => {
    expect((await admin.request("PUT", `/api/profiles/${miaId}/pin`, { pin: "1234" })).status).toBe(
      204,
    );
    const browser = await signIn("admin", password);

    const locked = await browser.request("POST", `/api/profiles/${miaId}/switch`, {});
    expect(locked.status).toBe(403);
    expect(locked.json).toMatchObject({ _tag: "ProfileLocked", requires: "pin" });
    const wrong = await browser.request("POST", `/api/profiles/${miaId}/switch`, {
      secret: "0000",
    });
    expect(wrong.status).toBe(401);
    const oldCookie = browser.cookies.get("slipstream_session");
    const switched = await browser.request("POST", `/api/profiles/${miaId}/switch`, {
      secret: "1234",
    });
    expect(switched.status).toBe(200);
    expect(switched.json).toMatchObject({ user: { id: miaId, displayName: "Mia" } });
    expect(browser.cookies.get("slipstream_session")).not.toBe(oldCookie);

    // The old browser session ended with the switch.
    const stale = new Browser(server.url);
    stale.cookies.set("slipstream_session", oldCookie ?? "");
    expect((await stale.request("GET", "/api/auth/me")).status).toBe(401);

    // Mia sees only her channel and may not record.
    expect((await browser.request("GET", "/api/profiles/me")).json).toMatchObject({
      id: miaId,
      hasPin: true,
    });
    const channels = (await browser.request("GET", "/api/channels")).json as Array<Channel>;
    expect(channels.map((channel) => channel.id)).toEqual([news.id]);
    expect((await browser.request("GET", `/api/channels/${f1.id}`)).status).toBe(404);
    const record = await browser.request("POST", "/api/recordings", {
      _tag: "Programme",
      programmeId: upcoming.id,
    });
    expect(record.status).toBe(403);
    const access = await browser.request("PATCH", `/api/profiles/${miaId}`, {
      access: { mayRecord: true },
    });
    expect(access.status).toBe(403);
    expect(
      (await browser.request("PATCH", `/api/profiles/${miaId}`, { avatarTone: "green" })).json,
    ).toMatchObject({ avatarTone: "green" });

    // Her own PIN changes only with the current one.
    expect(
      (await browser.request("PUT", `/api/profiles/${miaId}/pin`, { pin: "4321" })).status,
    ).toBe(401);
    expect(
      (
        await browser.request("PUT", `/api/profiles/${miaId}/pin`, {
          pin: "4321",
          currentPin: "1234",
        })
      ).status,
    ).toBe(204);
    expect(
      (await browser.request("POST", `/api/profiles/${miaId}/pin/verify`, { pin: "4321" })).status,
    ).toBe(204);

    // Signed in as someone who is not an admin, a browser opens nobody else, whatever they know.
    const back = await browser.request("POST", `/api/profiles/${adminId}/switch`, {
      secret: password,
    });
    expect(back.status).toBe(403);
  });

  it("approves a household TV that never acts as an admin and switches without a new token", async () => {
    const tv = new Browser(server.url);
    const grant = (await tv.request("POST", "/api/auth/device-code", {
      name: "Living Room Shield",
      kind: "tv",
    })) as { json: { deviceCode: string; userCode: string } };
    const approved = await admin.request("POST", "/api/auth/device-code/approve", {
      userCode: grant.json.userCode,
      approve: true,
      household: true,
    });
    expect(approved.json).toMatchObject({ userId: adminId });
    const login = (await tv.request("POST", "/api/auth/device-code/token", {
      deviceCode: grant.json.deviceCode,
    })) as { json: { token: string; device: { household?: boolean } } };
    expect(login.json.device.household).toBe(true);
    const call = bearer(login.json.token);
    expect((await call("GET", "/api/auth/me")).json).toMatchObject({ id: adminId, role: "user" });
    expect((await call("GET", "/api/guests")).status).toBe(403);

    const switched = await call("POST", `/api/profiles/${miaId}/switch`, { secret: "4321" });
    expect(switched.status).toBe(200);
    expect(switched.json).toMatchObject({ user: { id: miaId }, device: { household: true } });
    expect(switched.json).not.toHaveProperty("token");
    expect((await call("GET", "/api/auth/me")).json).toMatchObject({ id: miaId });
  });

  it("signs an admin's own phone in as another profile, which cannot go on from there", async () => {
    const login = await admin.request("POST", "/api/auth/login", {
      username: "admin",
      password,
      device: { name: "Pixel", kind: "phone" },
    });
    const phone = bearer((login.json as { token: string }).token);
    const locked = await phone("POST", `/api/profiles/${miaId}/switch`, {});
    expect(locked.json).toMatchObject({ _tag: "ProfileLocked", requires: "pin" });
    const switched = await phone("POST", `/api/profiles/${miaId}/switch`, { secret: "4321" });
    expect(switched.json).toMatchObject({ user: { id: miaId }, device: { name: "Pixel" } });
    // The admin's own sign-in stays; the new one is Mia's and opens nobody else.
    expect((await phone("GET", "/api/auth/me")).json).toMatchObject({ id: adminId });
    const mias = bearer((switched.json as { token: string }).token);
    expect((await mias("GET", "/api/auth/me")).json).toMatchObject({ id: miaId, role: "user" });
    const back = await mias("POST", `/api/profiles/${adminId}/switch`, { secret: password });
    expect(back.status).toBe(403);
  });

  it("gives nobody admin rights from a household TV on an admin's profile", async () => {
    const shared = await newDevice("Kitchen Shield");
    await admin.request("POST", "/api/auth/device-code/approve", {
      userCode: shared.userCode,
      approve: true,
      household: true,
    });
    const tv = bearer(await shared.token());
    expect((await tv("GET", "/api/auth/me")).json).toMatchObject({ id: adminId, role: "user" });

    // Nor can it sign in another one, the admin's own or a shared one.
    const other = await newDevice("Bedroom Shield");
    const approval = { userCode: other.userCode, approve: true };
    expect((await tv("POST", "/api/auth/device-code/approve", approval)).status).toBe(403);
    expect(
      (await tv("POST", "/api/auth/device-code/approve", { ...approval, household: true })).status,
    ).toBe(403);

    // A first PIN would replace the password that switching a browser to the admin asks for.
    expect((await tv("PUT", `/api/profiles/${adminId}/pin`, { pin: "9999" })).status).toBe(403);
    expect((await admin.request("GET", "/api/profiles/me")).json).toMatchObject({ hasPin: false });
  });
});

/** Creates a guest invite for `name` and reads the token from its link. */
const invite = async (name: string) => {
  const created = await admin.request("POST", "/api/guests/invites", {
    name,
    access: { channelIds: [news.id], collectionIds: [], mayRecord: false, maxStreams: 1 },
    expiry: "sevenDays",
  });
  expect(created.status).toBe(200);
  const body = created.json as { id: string; url: string; expiresAt?: string };
  return { ...body, token: new URL(body.url).searchParams.get("token") ?? "" };
};

let lisaId: string;
let lisa: Browser;

describe("guests", () => {
  it("invites a guest by link, who accepts it exactly once", async () => {
    const created = await invite("Lisa");
    expect(created.url).toMatch(/\/invite\?token=/);
    expect(created.expiresAt).toBeDefined();
    const pending = (await admin.request("GET", "/api/guests/invites")).json as Array<{
      url: string;
    }>;
    expect(pending.map((entry) => entry.url)).toEqual([created.url]);

    const stranger = new Browser(server.url);
    expect(
      (await stranger.request("POST", "/api/invites/lookup", { token: created.token })).json,
    ).toMatchObject({ name: "Lisa", invitedBy: "Admin", access: { mayRecord: false } });
    expect(
      (await stranger.request("POST", "/api/invites/lookup", { token: "made-up" })).status,
    ).toBe(404);

    const taken = await stranger.request("POST", "/api/invites/accept", {
      token: created.token,
      username: "admin",
      password: "lisa password 1",
    });
    expect(taken.json).toMatchObject({ _tag: "Conflict", code: "usernameTaken" });
    lisa = new Browser(server.url);
    const accepted = await lisa.request("POST", "/api/invites/accept", {
      token: created.token,
      username: "Lisa",
      password: "lisa password 1",
    });
    expect(accepted.status).toBe(200);
    expect(accepted.json).toMatchObject({ user: { username: "lisa", displayName: "Lisa" } });
    lisaId = (accepted.json as { user: { id: string } }).user.id;

    const used = await stranger.request("POST", "/api/invites/lookup", { token: created.token });
    expect(used.status).toBe(410);
    expect(used.json).toMatchObject({ _tag: "InviteInvalid", reason: "used" });
    expect((await admin.request("GET", "/api/guests/invites")).json).toEqual([]);
  });

  it("shows a guest only what their access allows", async () => {
    expect((await lisa.request("GET", "/api/profiles")).json).toMatchObject([
      { id: lisaId, kind: "guest" },
    ]);
    expect((await lisa.request("POST", `/api/profiles/${adminId}/switch`, {})).status).toBe(403);
    const nowNext = (await lisa.request("GET", "/api/guide/now-next")).json as Array<{
      channelId: string;
    }>;
    expect(nowNext.map((entry) => entry.channelId)).toEqual([news.id]);
    expect((await lisa.request("GET", "/api/collections")).json).toEqual([]);
    expect((await lisa.request("GET", "/api/guests")).status).toBe(403);
    expect((await lisa.request("GET", "/api/recordings")).json).toEqual([]);
    const live = await lisa.request("POST", "/api/playback/sessions", {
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
  });

  it("lists guests with where they were last seen, and lets admins change them", async () => {
    const guests = (await admin.request("GET", "/api/guests")).json as Array<{
      id: string;
      lastSeenAt?: string;
      lastSeenFrom?: string;
    }>;
    expect(guests).toHaveLength(1);
    expect(guests[0]).toMatchObject({ id: lisaId, lastSeenFrom: "home" });
    expect(guests[0]?.lastSeenAt).toBeDefined();
    expect(
      (await admin.request("PATCH", `/api/guests/${lisaId}`, { displayName: "Lisa M." })).json,
    ).toMatchObject({ displayName: "Lisa M.", kind: "guest" });
    expect(
      (await admin.request("PATCH", `/api/guests/${adminId}`, { displayName: "X" })).status,
    ).toBe(404);
  });

  it("revokes an invite", async () => {
    const created = await invite("Tom");
    expect((await admin.request("DELETE", `/api/guests/invites/${created.id}`)).status).toBe(204);
    expect((await admin.request("DELETE", `/api/guests/invites/${created.id}`)).status).toBe(404);
    const lookup = await admin.request("POST", "/api/invites/lookup", { token: created.token });
    expect(lookup.json).toMatchObject({ _tag: "InviteInvalid", reason: "revoked" });
  });
});

let recordingId: string;

describe("recording settings and record options", () => {
  it("starts from the shipped defaults and validates what admins save", async () => {
    expect((await lisa.request("GET", "/api/settings/recording")).json).toEqual({
      extraTime: { padding: { beforeMinutes: 2, afterMinutes: 10 }, overrides: [] },
      artworkOrder: ["guide", "frame"],
      planAheadDays: 8,
    });
    const channelOverride = {
      _tag: "Channel",
      channelId: f1.id,
      padding: { beforeMinutes: 5, afterMinutes: 60 },
    };
    const duplicate = await admin.request("PUT", "/api/settings/recording", {
      extraTime: {
        padding: { beforeMinutes: 2, afterMinutes: 10 },
        overrides: [channelOverride, channelOverride],
      },
      artworkOrder: ["guide", "frame"],
    });
    expect(duplicate.status).toBe(422);
    expect(duplicate.json).toMatchObject({
      problems: [{ path: "extraTime.overrides.1", code: "duplicateChannel" }],
    });
    const unknown = await admin.request("PUT", "/api/settings/recording", {
      extraTime: {
        padding: { beforeMinutes: 2, afterMinutes: 10 },
        overrides: [{ ...channelOverride, channelId: "gone" }],
      },
      artworkOrder: [],
    });
    expect(unknown.status).toBe(404);
    const settings = {
      extraTime: {
        padding: { beforeMinutes: 2, afterMinutes: 10 },
        overrides: [
          channelOverride,
          {
            _tag: "Category",
            category: "nachrichten",
            padding: { beforeMinutes: 3, afterMinutes: 15 },
          },
        ],
      },
      artworkOrder: ["frame", "guide"],
      planAheadDays: 8,
    };
    expect((await lisa.request("PUT", "/api/settings/recording", settings)).status).toBe(403);
    expect((await admin.request("PUT", "/api/settings/recording", settings)).json).toEqual(
      settings,
    );
    expect((await admin.request("GET", "/api/settings/recording")).json).toEqual(settings);
  });

  it("answers record options and records with the default extra time", async () => {
    const options = await admin.request("GET", `/api/programmes/${upcoming.id}/record-options`);
    expect(options.status).toBe(200);
    expect(options.json).toMatchObject({
      programmeId: upcoming.id,
      extraTime: {
        padding: { beforeMinutes: 3, afterMinutes: 15 },
        source: { _tag: "Category", category: "nachrichten" },
      },
      goesTo: { automatic: true, newCollection: true, initial: { _tag: "Automatic" } },
      automaticGroup: { source: "title" },
      status: { _tag: "NotScheduled" },
    });

    const created = await admin.request("POST", "/api/recordings", {
      _tag: "Programme",
      programmeId: upcoming.id,
    });
    expect(created.status).toBe(200);
    expect(created.json).toMatchObject({
      padding: { beforeMinutes: 3, afterMinutes: 15 },
      artwork: { _tag: "Generated", style: "news", channelId: news.id },
    });
    recordingId = (created.json as { id: string }).id;
    expect(
      (await admin.request("GET", `/api/programmes/${upcoming.id}/record-options`)).json,
    ).toMatchObject({
      status: { _tag: "Recorded", recordingId, padding: { beforeMinutes: 3, afterMinutes: 15 } },
    });

    // Lisa sees the channel but not where the recording lands, and may not record.
    const forLisa = (await lisa.request("GET", `/api/programmes/${upcoming.id}/record-options`))
      .json as Record<string, unknown>;
    expect(forLisa).toMatchObject({ status: { _tag: "Household", adminId } });
    expect(forLisa).not.toHaveProperty("goesTo");
    expect((await lisa.request("GET", `/api/recordings/${recordingId}`)).status).toBe(404);

    // A programme on a channel she may not see does not exist for her.
    const nowNext = (await admin.request("GET", "/api/guide/now-next")).json as Array<{
      channelId: string;
      next?: Programme;
    }>;
    const hiddenId = nowNext.find((entry) => entry.channelId === f1.id)?.next?.id ?? "none";
    expect((await admin.request("GET", `/api/programmes/${hiddenId}/record-options`)).status).toBe(
      200,
    );
    expect((await lisa.request("GET", `/api/programmes/${hiddenId}/record-options`)).status).toBe(
      404,
    );
  });

  it("shows a profile limited to its own recordings only those, and lets it share one", async () => {
    const created = await admin.request("POST", "/api/profiles", {
      displayName: "Own",
      avatarTone: "blue",
      access: { ownRecordingsOnly: true, mayRecord: true },
      login: { username: "own", password: "own recordings only 1" },
    });
    expect(created.json).toMatchObject({ access: { ownRecordingsOnly: true, mayRecord: true } });
    const ownId = (created.json as { id: string }).id;
    const own = await signIn("own", "own recordings only 1");

    expect(await listed(admin)).toContain(recordingId);
    expect(await listed(own)).toEqual([]);
    expect((await own.request("GET", `/api/recordings/${recordingId}`)).status).toBe(404);
    // It records the airing as if nobody did, and becomes an owner of the one recording.
    expect(
      (await own.request("GET", `/api/programmes/${upcoming.id}/record-options`)).json,
    ).toMatchObject({ status: { _tag: "NotScheduled" } });
    const shared = await own.request("POST", "/api/recordings", {
      _tag: "Programme",
      programmeId: upcoming.id,
    });
    expect(shared.json).toMatchObject({ id: recordingId, ownerIds: [adminId, ownId] });
    expect(await listed(own)).toEqual([recordingId]);

    // Deleting it leaves the other owner's copy alone.
    expect((await own.request("DELETE", `/api/recordings/${recordingId}`)).status).toBe(204);
    expect(await listed(own)).toEqual([]);
    expect(await listed(admin)).toContain(recordingId);
    expect((await admin.request("DELETE", `/api/profiles/${ownId}`)).status).toBe(204);
  });

  it("keeps server playback settings and the probe's result apart", async () => {
    const initial = (await admin.request("GET", "/api/settings/playback")).json;
    expect(initial).toEqual({
      hardwareAcceleration: "auto",
      preference: "quality",
      pictureConversions: "unlimited",
      quality: { home: "auto", away: "auto", mobile: "auto" },
    });
    const next = {
      hardwareAcceleration: "off",
      preference: "power",
      pictureConversions: "3",
      quality: { home: "original", away: "4000", mobile: "2000" },
    };
    expect((await lisa.request("PUT", "/api/settings/playback", next)).status).toBe(403);
    expect((await admin.request("PUT", "/api/settings/playback", next)).json).toEqual(next);
    expect((await lisa.request("GET", "/api/settings/playback")).json).toEqual(next);
    // Only the offered choices: no limit, automatic, or 1 to 10.
    for (const pictureConversions of ["0", "11", 2, "none"]) {
      expect(
        (await admin.request("PUT", "/api/settings/playback", { ...next, pictureConversions }))
          .status,
      ).toBe(400);
    }
    // Every setting is saved together: one left out is refused.
    const { pictureConversions: _left, ...partial } = next;
    expect((await admin.request("PUT", "/api/settings/playback", partial)).status).toBe(400);
  });

  it("keeps live TV running and its rewind buffer as an admin sets it", async () => {
    // Everyone reads the defaults: 10 minutes running, the buffer kept for an hour.
    expect((await lisa.request("GET", "/api/settings/live")).json).toEqual({
      keepRunning: 10,
      keepBufferMinutes: 60,
    });
    const next = { keepRunning: "programmeEnd", keepBufferMinutes: 0 };
    expect((await lisa.request("PUT", "/api/settings/live", next)).status).toBe(403);
    expect((await admin.request("PUT", "/api/settings/live", next)).json).toEqual(next);
    expect((await lisa.request("GET", "/api/settings/live")).json).toEqual(next);
    // Out of range: at most an hour running, at most a day of buffer.
    for (const invalid of [
      { keepRunning: 0, keepBufferMinutes: 60 },
      { keepRunning: 61, keepBufferMinutes: 60 },
      { keepRunning: 10, keepBufferMinutes: 24 * 60 + 1 },
    ]) {
      expect((await admin.request("PUT", "/api/settings/live", invalid)).status).toBe(400);
    }
    expect((await admin.request("GET", "/api/settings/live")).json).toEqual(next);
  });

  it("keeps the days for a paused show when an app that doesn't know them saves", async () => {
    const saved = { keepRunning: 1, keepBufferMinutes: 60, keepPausedDays: 7 };
    expect((await admin.request("PUT", "/api/settings/live", saved)).json).toEqual(saved);
    const older = { keepRunning: 5, keepBufferMinutes: 60 };
    const after = { ...older, keepPausedDays: 7 };
    expect((await admin.request("PUT", "/api/settings/live", older)).json).toEqual(after);
    expect((await lisa.request("GET", "/api/settings/live")).json).toEqual(after);
    const off = { ...older, keepPausedDays: 0 };
    expect((await admin.request("PUT", "/api/settings/live", off)).json).toEqual(off);
  });
});

describe("artwork", () => {
  it("serves no frame before one was grabbed, and none of what the caller cannot see", async () => {
    const frame = await admin.request("GET", `/api/artwork/frames/${recordingId}`);
    expect(frame.status).toBe(404);
    expect(frame.json).toMatchObject({ entity: "frame" });
    expect((await lisa.request("GET", `/api/artwork/frames/${recordingId}`)).json).toMatchObject({
      entity: "recording",
    });
  });
});

const readRecording = async () =>
  (await admin.request("GET", "/api/settings/recording")).json as Record<string, unknown>;
const saveRecording = (value: unknown) => admin.request("PUT", "/api/settings/recording", value);

describe("how far ahead series are scheduled", () => {
  it("ships with 8 days, takes 1 to 30, and stays when an app that doesn't know it saves", async () => {
    const { planAheadDays, ...older } = await readRecording();
    expect(planAheadDays).toBe(8);
    for (const invalid of [0, 31, 1.5]) {
      expect((await saveRecording({ ...older, planAheadDays: invalid })).status).toBe(400);
    }
    expect((await saveRecording({ ...older, planAheadDays: 14 })).json).toMatchObject({
      planAheadDays: 14,
    });
    expect((await saveRecording(older)).json).toMatchObject({ planAheadDays: 14 });
    expect(await readRecording()).toMatchObject({ planAheadDays: 14 });
    await saveRecording({ ...older, planAheadDays: 8 });
  });

  it("plans again at once when it changes", async () => {
    const created = await admin.request("POST", "/api/rules", {
      name: "News",
      enabled: true,
      matcher: matcher(),
      padding: { beforeMinutes: 0, afterMinutes: 0 },
      retention: { _tag: "KeepAll" },
      skipRepeats: false,
    });
    expect(created.status).toBe(200);
    const ruleId = (created.json as { id: string }).id;
    const starts = async () =>
      (
        (await admin.request("GET", "/api/recordings")).json as Array<
          Programme & { state: string; ruleId?: string }
        >
      )
        .filter((entry) => entry.ruleId === ruleId && entry.state === "scheduled")
        .map((entry) => Date.parse(entry.start));
    const before = await starts();
    const settings = await readRecording();
    await saveRecording({ ...settings, planAheadDays: 1 });
    const oneDay = await starts();
    // None at all when today's airing is the one recorded by hand above and tomorrow's is over a day off.
    const dayEnd = Date.now() + 24 * 3_600_000;
    expect(new Set(oneDay)).toEqual(new Set(before.filter((start) => start < dayEnd)));
    expect(oneDay.length).toBeLessThan(before.length);
    await saveRecording(settings);
    expect(new Set(await starts())).toEqual(new Set(before));
    await admin.request("DELETE", `/api/rules/${ruleId}`);
    // An airing on right now is being recorded already, and outlives its rule.
    const left = (await admin.request("GET", "/api/recordings")).json as Array<{
      id: string;
      title: string;
      state: string;
    }>;
    for (const { id } of left.filter(
      (entry) => entry.title === upcoming.title && entry.state === "recording",
    )) {
      expect((await admin.request("DELETE", `/api/recordings/${id}`)).status).toBeLessThan(300);
    }
  });
});

/** A matcher for the upcoming programme's title. */
const matcher = () => ({
  channels: [],
  title: [{ _tag: "IsExactly", values: [upcoming.title] }],
  categories: [],
  weekdays: [],
});

describe("previews", () => {
  it("previews a draft collection with where recordings come from and what stays elsewhere", async () => {
    const draft = {
      name: "Abendnachrichten",
      rank: 0,
      matcher: matcher(),
      labels: [],
      layout: { parts: [], path: ["{date}"] },
    };
    const first = (await admin.request("POST", "/api/collections/preview", { collection: draft }))
      .json as {
      recordings: Array<{ recordingId: string; from?: { source: string } }>;
      elsewhere?: Array<unknown>;
    };
    expect(first.recordings.find((entry) => entry.recordingId === recordingId)).toMatchObject({
      from: { source: "title" },
    });
    expect(first.elsewhere).toEqual([]);

    const pinned = await admin.request("POST", "/api/collections", { ...draft, name: "Pinned" });
    const pinnedId = (pinned.json as { id: string }).id;
    await admin.request("PATCH", `/api/recordings/${recordingId}`, {
      pinnedCollectionId: pinnedId,
    });
    const second = (await admin.request("POST", "/api/collections/preview", { collection: draft }))
      .json as { elsewhere?: Array<unknown> };
    expect(second.elsewhere).toEqual([
      { recordingId, title: upcoming.title, collectionId: pinnedId, reason: "pinned" },
    ]);
  });

  it("says where a rule's matches would land", async () => {
    const preview = (
      await admin.request("POST", "/api/rules/preview", {
        rule: {
          name: "News",
          enabled: true,
          matcher: matcher(),
          padding: { beforeMinutes: 1, afterMinutes: 2 },
          retention: { _tag: "KeepAll" },
          skipRepeats: true,
        },
      })
    ).json as { matches: Array<{ group?: { source: string } }> };
    expect(preview.matches.length).toBeGreaterThan(0);
    expect(preview.matches[0]?.group).toBeDefined();
  });
});

describe("streams", () => {
  it("shows each source's budget and refuses live viewing when every stream is kept", async () => {
    expect(
      (
        await admin.request("PATCH", `/api/sources/${sourceId}`, {
          maxStreams: 1,
          keptForRecordings: 2,
        })
      ).status,
    ).toBe(422);
    const patched = await admin.request("PATCH", `/api/sources/${sourceId}`, {
      maxStreams: 1,
      keptForRecordings: 1,
    });
    expect(patched.json).toMatchObject({ maxStreams: 1, keptForRecordings: 1 });
    expect((await lisa.request("GET", "/api/streams")).json).toEqual([
      {
        sourceId,
        name: "Fake",
        counts: { maxStreams: 1, keptForRecordings: 1, recording: 0, watching: 0 },
        uses: [],
      },
    ]);
    const live = await admin.request("POST", "/api/playback/sessions", {
      source: { _tag: "Live", channelId: news.id },
      capabilities: {
        video: [],
        audio: [],
        audioPassthrough: [],
        hdr: false,
        canDeinterlace: true,
      },
      quality: { _tag: "Auto" },
    });
    expect(live.status).toBe(409);
    expect(live.json).toMatchObject({ _tag: "StreamLimitReached", reason: "sourceFull", sourceId });
    expect((await admin.request("POST", "/api/streams/watching/nope/stop")).status).toBe(404);
  });
});

describe("typed client", () => {
  it("decodes every new group's answers with the contract", async () => {
    const login = (await new Browser(server.url).request("POST", "/api/auth/login", {
      username: "admin",
      password,
      device: { name: "Pixel", kind: "phone" },
    })) as { json: { token: string } };
    const client = HttpApiClient.make(SlipstreamApi, { baseUrl: server.url }).pipe(
      Effect.provide(
        Layer.mergeAll(
          FetchHttpClient.layer,
          HttpApiMiddleware.layerClient(Authentication, ({ next, request }) =>
            next(HttpClientRequest.bearerToken(request, Redacted.make(login.json.token))),
          ),
        ),
      ),
    );
    const answers = await Effect.runPromise(
      Effect.flatMap(client, (api) =>
        Effect.all({
          me: api.profiles.me(),
          guests: api.guests.list(),
          settings: api.settings.recording(),
          playback: api.settings.playback(),
          streams: api.streams.list(),
          options: api.programmes.recordOptions({ params: { programmeId: upcoming.id as never } }),
        }),
      ),
    );
    expect(answers.me.id).toBe(adminId);
    expect(answers.guests.map((guest) => guest.kind)).toEqual(["guest"]);
    expect(answers.settings.artworkOrder).toEqual(["frame", "guide"]);
    expect(answers.playback.pictureConversions).toBe("3");
    expect(answers.streams[0]?.counts.maxStreams).toBe(1);
    expect(answers.options.status._tag).toBe("Recorded");
  });
});
