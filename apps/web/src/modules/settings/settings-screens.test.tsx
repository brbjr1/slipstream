// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { optionLabels, pickOption, selectedText, selectTrigger } from "~/test/select.ts";
import { DateTime } from "effect";
import {
  ChannelId,
  PlaybackSessionId,
  type Profile,
  RecordingId,
  SourceId,
  UserId,
  type User,
} from "@slipstream/domain";
import { mockPin } from "~/api/mock/household.ts";
import { makeMockServer } from "~/api/mock/server.ts";
import type { OverlayComponentProps } from "~/shell/overlay-host.tsx";
import { defaultPrefs, prefKeys, readPrefs, savePrefs } from "~/modules/watch/player-prefs.ts";
import { autosaveDelay } from "./use-autosave.ts";
import { DeviceSection } from "./device-section.tsx";
import { PlaybackSection } from "./playback-section.tsx";
import PinDialog from "./pin-dialog.tsx";
import { ProfileDialog } from "./profile-dialog.tsx";
import { RightNowSection } from "./right-now-section.tsx";
import { RecordingSection } from "./recording-section.tsx";
import { SourcesSection } from "./sources-section.tsx";
import { mountWithMock } from "./test-support.tsx";
import { UsersSection } from "./users-section.tsx";

const alex: User = {
  id: UserId.make("alex"),
  username: "alex",
  displayName: "Alex",
  role: "admin",
  createdAt: DateTime.makeUnsafe(0),
};

const kimId = UserId.make("kim");
const username = () => document.querySelector<HTMLInputElement>("#profile-username");

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
  document.body.innerHTML = "";
});

const button = (name: string) =>
  [...document.querySelectorAll<HTMLElement>("button, [role=button]")].find(
    (element) =>
      element.getAttribute("aria-label") === name || element.textContent?.trim() === name,
  );

describe("Sources", () => {
  it("fills Edit source when the page opens with it", async () => {
    const view = await mountWithMock(<SourcesSection />, "/?dlg=source:tvproxy");
    cleanup = view.cleanup;
    await view.waitFor(() =>
      expect(document.querySelector<HTMLInputElement>("#source-form-name")?.value).toBe("tvproxy"),
    );
  });

  it("deletes a source with its channels after saying what goes", async () => {
    const view = await mountWithMock(<SourcesSection />, "/?dlg=source:tvproxy");
    cleanup = view.cleanup;
    await view.waitFor(() => expect(button("Delete source")?.hasAttribute("disabled")).toBe(false));
    const { data } = view.server;
    await view.click(button("Delete source"));
    await view.waitFor(() => expect(document.body.textContent).toContain("Delete tvproxy?"));
    expect(document.body.textContent).toContain(
      "Its 6 channels are deleted too. 10 scheduled recordings are cancelled. Its guide data goes too.",
    );
    expect(data.sources.some((source) => source.id === "tvproxy")).toBe(true);
    let added = false;
    const watcher = new MutationObserver(() => {
      added ||= document.querySelector("[role=dialog] h2")?.textContent === "Add source";
    });
    watcher.observe(document.body, { childList: true, subtree: true, characterData: true });
    await view.click(button("Delete"));
    await view.waitFor(() =>
      expect(data.sources.some((source) => source.id === "tvproxy")).toBe(false),
    );
    // The two the backup source carries too stay.
    expect(data.channels).toHaveLength(2);
    await view.waitFor(() => expect(view.text()).not.toContain("tvproxy"));
    await view.waitFor(() => expect(document.querySelector("#source-form-name")).toBeNull());
    watcher.disconnect();
    // The form never turns into that of a new source on its way out.
    expect(added).toBe(false);
  });
});

const openRightNow = async (before?: (request: Request) => Promise<void> | undefined) => {
  const view = await mountWithMock(<RightNowSection />, "/", {}, before);
  cleanup = view.cleanup;
  return view;
};

describe("Right now", () => {
  const since = DateTime.makeUnsafe(Date.now() - 60_000);
  const openWatching = async () => {
    const view = await openRightNow();
    const { data } = view.server;
    data.watching.push({
      _tag: "Watching",
      channelId: ChannelId.make("arte"),
      playbackSessionId: PlaybackSessionId.make("kim-arte"),
      since,
      userId: kimId,
      deviceName: "Pixel 9",
    });
    await view.client.invalidateQueries();
    await view.waitFor(() => expect(view.text()).toContain("Kim · Pixel 9 · since"));
    return view;
  };

  it("shows who is on which stream, and how well it runs", async () => {
    const view = await openWatching();
    const text = view.text();
    expect(text).toContain("2 of 2 streams in use");
    expect(text).toContain("arte");
    expect(text).toContain("Sky Sport F1");
    expect(text).toMatch(/Recording: .+ · since/u);
    expect(text).toMatch(/7\.8\sMbit\/s · 1 reconnect/u);
  });

  it("asks before it stops a viewer, and stops that one", async () => {
    const view = await openWatching();
    const { data } = view.server;
    await view.click(button("Stop arte for Kim"));
    expect(view.text()).toContain("Stop arte for Kim?");
    await view.click(button("Cancel"));
    expect(data.watching).toHaveLength(1);
    expect(document.activeElement).toBe(button("Stop arte for Kim"));

    await view.click(button("Stop arte for Kim"));
    const confirm = document.querySelector("button.btn-danger");
    expect(document.activeElement).toBe(confirm);
    await view.click(confirm);
    await view.waitFor(() => expect(view.text()).not.toContain("Kim · Pixel 9"));
    expect(data.watching).toEqual([]);
  });

  it("says nothing about names before every answer is there", async () => {
    const held = Promise.withResolvers<void>();
    const view = await openRightNow((request) =>
      new URL(request.url).pathname === "/api/recordings" ? held.promise : undefined,
    );
    await view.settle(200);
    expect(view.text()).not.toMatch(/Deleted|Someone|streams in use/u);
    held.resolve();
    await view.waitFor(() => expect(view.text()).toMatch(/Recording: .+ · since/u));
    expect(view.text()).not.toMatch(/Deleted|Someone/u);
  });

  it("still shows the streams when the names can't be read", async () => {
    const view = await openRightNow((request) =>
      new URL(request.url).pathname === "/api/recordings"
        ? Promise.reject(new Error("down"))
        : undefined,
    );
    await view.waitFor(() => expect(view.text()).toContain("1 of 2 streams in use"));
    expect(view.text()).toContain("Recording: Deleted recording");
  });

  it("names a channel that is kept ready", async () => {
    const view = await openRightNow();
    view.server.data.keptReady.push({
      sourceId: SourceId.make("tvproxy"),
      channelId: ChannelId.make("arte"),
    });
    await view.client.invalidateQueries();
    await view.waitFor(() => expect(view.text()).toMatch(/arte.*Kept ready, nobody is watching/u));
    expect(view.text()).toContain("1 of 2 streams in use");
  });

  it("takes a viewer who is gone already as stopped, and keeps the focus on the page", async () => {
    const view = await openWatching();
    await view.click(button("Stop arte for Kim"));
    view.server.data.watching.splice(0);
    await view.click(document.querySelector("button.btn-danger"));
    await view.waitFor(() => expect(view.text()).not.toContain("Stop arte for Kim?"));
    expect(view.text()).not.toContain("Something went wrong");
    await view.waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(document.activeElement?.querySelector("#now-recordings")).not.toBeNull();
  });

  it("names a paused show that is kept, and says what Stop does", async () => {
    const view = await openWatching();
    view.server.data.watching.splice(0, 1, {
      _tag: "Watching",
      channelId: ChannelId.make("arte"),
      playbackSessionId: PlaybackSessionId.make("kept:1"),
      since,
      userId: kimId,
      paused: { title: "Runaway Bride", until: DateTime.makeUnsafe(Date.now() + 60_000) },
    });
    await view.client.invalidateQueries();
    await view.waitFor(() =>
      expect(view.text()).toMatch(/Kim · paused: Runaway Bride · channel runs until /u),
    );
    await view.click(button("Stop arte for Kim"));
    await view.waitFor(() => expect(view.text()).toContain("Stop keeping Runaway Bride for Kim?"));
  });

  it("shows who plays a recording", async () => {
    const view = await openRightNow();
    await view.waitFor(() => expect(view.text()).toContain("Nobody"));
    view.server.data.recordingViewers.push({
      playbackSessionId: PlaybackSessionId.make("kim-race"),
      recordingId: RecordingId.make("race"),
      title: "Big race",
      userId: kimId,
      since,
    });
    await view.client.invalidateQueries();
    await view.waitFor(() => expect(view.text()).toMatch(/Big race.*Kim · since/u));
    expect(view.text()).not.toContain("Nobody");
  });

  it("says for each viewer what is converted, and on what", async () => {
    const view = await openWatching();
    const { data } = view.server;
    const arte = { _tag: "Watching", channelId: ChannelId.make("arte"), since } as const;
    data.watching.push(
      { ...arte, playbackSessionId: PlaybackSessionId.make("alex-arte"), deviceName: "Shield" },
      { ...arte, playbackSessionId: PlaybackSessionId.make("new-arte"), deviceName: "Tablet" },
    );
    data.recordingViewers.push({
      playbackSessionId: PlaybackSessionId.make("kim-race"),
      recordingId: RecordingId.make("race"),
      title: "Big race",
      userId: kimId,
      since,
    });
    data.conversions = {
      streams: [
        {
          playbackSessionId: PlaybackSessionId.make("kim-arte"),
          soundConverted: false,
          encoder: "qsv",
        },
        { playbackSessionId: PlaybackSessionId.make("alex-arte"), soundConverted: true },
        { playbackSessionId: PlaybackSessionId.make("kim-race"), soundConverted: false },
      ],
    };
    await view.client.invalidateQueries();
    await view.waitFor(() => expect(view.text()).toContain("Big race"));
    const text = view.text();
    expect(text).toMatch(
      /Pixel 9 · since [^·]+Picture converted · GPU \(Intel Quick Sync\).*Shield · since [^·]+Sound converted/u,
    );
    // Nothing was sent to the third one yet.
    expect(text.match(/converted/gu)).toHaveLength(3);
    expect(text).toMatch(/Big race.*Not converted/u);
  });

  it("shows a recording being made smaller only while it is", async () => {
    const view = await openRightNow();
    await view.waitFor(() => expect(view.text()).toContain("Nobody"));
    expect(view.text()).not.toContain("In the background");
    const { data } = view.server;
    const [known] = data.recordings;
    if (known === undefined) throw new Error("no recording");
    data.conversions = { streams: [], shrinking: { recordingId: known.id, encoder: "nvenc" } };
    await view.client.invalidateQueries();
    await view.waitFor(() => expect(view.text()).toContain("Being made smaller · GPU (NVENC)"));
    expect(document.querySelector("#now-background")?.textContent).toContain(known.title);
    data.conversions = { streams: [] };
    await view.client.invalidateQueries();
    await view.waitFor(() => expect(view.text()).not.toContain("In the background"));
  });

  it.each(["/api/streams/conversions", "/api/streams/kept-ready", "/api/captures"])(
    "still shows the streams while %s fails, also when it is asked again",
    async (path) => {
      const held = Promise.withResolvers<void>();
      let asked = 0;
      const view = await openRightNow((request) => {
        if (new URL(request.url).pathname !== path) return undefined;
        asked += 1;
        return asked === 1 ? Promise.reject(new Error("down")) : held.promise;
      });
      await view.waitFor(() => expect(view.text()).toContain("1 of 2 streams in use"));
      void view.client.invalidateQueries();
      await view.waitFor(() => expect(asked).toBeGreaterThan(1));
      await view.settle(50);
      expect(view.text()).toContain("1 of 2 streams in use");
      held.resolve();
    },
  );

  it("says when nothing runs", async () => {
    const view = await openRightNow();
    view.server.data.recordings = [];
    await view.client.invalidateQueries();
    await view.waitFor(() => expect(view.text()).toContain("0 of 2 streams in use"));
    expect(view.text()).toContain("Nothing running");
  });
});

const playerSwitch = () =>
  document.querySelector<HTMLElement>('[aria-labelledby="player-switch-label"]');
const field = (id: string) => document.querySelector<HTMLInputElement>(`#${id}`);
const openProfile = async (id: string) => {
  const view = await mountWithMock(
    <UsersSection me={alex} channels={[]} collections={[]} />,
    `/?dlg=profile:${id}`,
  );
  cleanup = view.cleanup;
  await view.waitFor(() => expect(field("profile-name")?.value).not.toBe(""));
  return view;
};

describe("Users & devices", () => {
  it("shows the household with Add profile last, guests, invites and devices", async () => {
    const view = await mountWithMock(<UsersSection me={alex} channels={[]} collections={[]} />);
    cleanup = view.cleanup;
    await view.waitFor(() => expect(view.text()).toContain("Invite for Lisa"));
    const text = view.text();
    expect(text).toContain("Alex · you");
    expect(text).toContain("Kim");
    expect(text).toContain("Tom");
    expect(text).toContain("Living Room Shield");
    const cards = [...view.host.querySelectorAll(".panel, button")].map((el) => el.textContent);
    expect(cards.findIndex((t) => t?.includes("Add profile"))).toBeGreaterThan(
      cards.findIndex((t) => t?.includes("Kim")),
    );
  });

  it("revokes a device with an inline confirm and says it is signed out", async () => {
    const view = await mountWithMock(<UsersSection me={alex} channels={[]} collections={[]} />);
    cleanup = view.cleanup;
    await view.waitFor(() => expect(button('Sign out "Pixel 9"')).toBeDefined());
    await view.click(button('Sign out "Pixel 9"'));
    const confirm = document.querySelector("button.btn-danger");
    expect(document.activeElement).toBe(confirm);
    await view.click(confirm);
    await view.waitFor(() => expect(view.text()).toContain("Signed out"));
    expect(view.server.data.devices.some((device) => device.name === "Pixel 9")).toBe(false);
  });

  it("renames a device in a dialog and the list follows", async () => {
    const view = await mountWithMock(<UsersSection me={alex} channels={[]} collections={[]} />);
    cleanup = view.cleanup;
    await view.waitFor(() => expect(button('Rename "Pixel 9"')).toBeDefined());
    await view.click(button('Rename "Pixel 9"'));
    const input = document.querySelector<HTMLInputElement>('input[id^="device-rename-"]');
    if (input === null) throw new Error("no name field");
    expect(input.value).toBe("Pixel 9");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
      input,
      "Alex's Pixel",
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await view.settle(30);
    await view.click(button("Save"));
    await view.waitFor(() => expect(button(`Rename "Alex's Pixel"`)).toBeDefined());
    expect(view.server.data.devices.find((device) => device.id === "pixel")?.name).toBe(
      "Alex's Pixel",
    );
  });

  it("offers Rename only on the devices someone who is not an admin owns", async () => {
    const kim: User = { ...alex, id: UserId.make("kim"), displayName: "Kim", role: "user" };
    const view = await mountWithMock(<UsersSection me={kim} channels={[]} collections={[]} />);
    cleanup = view.cleanup;
    await view.waitFor(() => expect(button('Sign out "Pixel 9"')).toBeDefined());
    expect(button('Rename "Pixel 9"')).toBeUndefined();
  });

  it("limits a profile to a source", async () => {
    const view = await mountWithMock(
      <UsersSection me={alex} channels={[]} collections={[]} />,
      "/?dlg=profile:kim",
    );
    cleanup = view.cleanup;
    await view.waitFor(() => expect(addAccess()).toBeDefined());
    await view.waitFor(() => expect(button("Remove tvproxy")).toBeUndefined());
    await pickOption(addAccess(), "tvproxy");
    await view.waitFor(() => expect(button("Remove tvproxy")).toBeDefined());
    await view.click(button("Save"));
    const kim = UserId.make("kim");
    await view.waitFor(() =>
      expect(view.server.data.household.access.get(kim)?.sourceIds).toEqual(["tvproxy"]),
    );
    // The channels picked before stay picked.
    expect(view.server.data.household.access.get(kim)?.channelIds).toEqual(["das-erste", "zdf"]);
    await view.waitFor(() => expect(view.text()).toContain("sees tvproxy"));
  });

  it("limits a profile to a group and leaves another out", async () => {
    const kim = UserId.make("kim");
    const view = await mountWithMock(
      <UsersSection me={alex} channels={makeMockServer().data.channels} collections={[]} />,
      "/?dlg=profile:kim",
    );
    cleanup = view.cleanup;
    await view.waitFor(() => expect(addAccess()).toBeDefined());
    await pickOption(addAccess(), "Local");
    await view.waitFor(() => expect(button("Remove Local")).toBeDefined());
    await pickOption(addExcept(), "Sport");
    await view.waitFor(() => expect(button("Remove Sport")).toBeDefined());
    await view.click(button("Save"));
    await view.waitFor(() =>
      expect(view.server.data.household.access.get(kim)).toMatchObject({
        groups: ["Local"],
        exceptGroups: ["Sport"],
      }),
    );
    await view.waitFor(() => expect(view.text()).toContain("except Sport"));
  });

  it("shows a profile's own sign-in and takes it away when switched off", async () => {
    const view = await mountWithMock(
      <UsersSection me={alex} channels={[]} collections={[]} />,
      "/?dlg=profile:kim",
    );
    cleanup = view.cleanup;
    await view.waitFor(() => expect(username()?.value).toBe("kim"));
    await view.click(document.querySelector<HTMLElement>('[aria-labelledby="login-switch-label"]'));
    await view.waitFor(() => expect(username()).toBeNull());
    await view.click(button("Save"));
    await view.waitFor(() => expect(view.server.data.household.withoutLogin.has(kimId)).toBe(true));
  });

  it("keeps the sign-in as it is when nothing about it changed", async () => {
    const view = await mountWithMock(
      <UsersSection me={alex} channels={[]} collections={[]} />,
      "/?dlg=profile:kim",
    );
    cleanup = view.cleanup;
    await view.waitFor(() => expect(document.querySelector("#profile-username")).not.toBeNull());
    await view.click(button("Save"));
    await view.waitFor(() => expect(document.querySelector("#profile-username")).toBeNull());
    expect(view.server.data.household.withoutLogin.has(kimId)).toBe(false);
  });

  it("turning it on shows both links", async () => {
    const view = await openProfile("kim");
    await view.waitFor(() => expect(playerSwitch()?.getAttribute("aria-disabled")).toBeNull());
    await view.click(playerSwitch());
    await view.waitFor(() => expect(field("player-playlist")).not.toBeNull());
    const login = view.server.data.household.players.get(kimId);
    expect(login?.username).toBe("kim");
    expect(login?.password).toMatch(/^[A-Za-z0-9._~-]{20}$/u);
    const query = `username=kim&password=${login?.password}`;
    expect(field("player-playlist")?.value).toBe(
      `${location.origin}/get.php?${query}&type=m3u_plus`,
    );
    expect(field("player-guide")?.value).toBe(`${location.origin}/xmltv.php?${query}`);
    expect(view.text()).toContain("Anyone with these links can watch.");
  });

  it("turning it off asks the server to remove it", async () => {
    const view = await openProfile("kim");
    await view.waitFor(() => expect(playerSwitch()?.getAttribute("aria-disabled")).toBeNull());
    await view.click(playerSwitch());
    await view.waitFor(() => expect(field("player-playlist")).not.toBeNull());
    const before = view.server.data.household.players.get(kimId);
    await view.click(playerSwitch());
    await view.waitFor(() => expect(field("player-playlist")).toBeNull());
    const { players } = view.server.data.household;
    expect(players.has(kimId)).toBe(false);
    // Turned off by mistake: on again gives the same login, so players go on.
    await view.click(playerSwitch());
    await view.waitFor(() => expect(field("player-playlist")).not.toBeNull());
    expect(players.get(kimId)).toEqual(before);
  });

  it("a taken username says so", async () => {
    const view = await openProfile("kim");
    view.server.data.household.players.set(alex.id, { username: "kim", password: "secret1" });
    await view.waitFor(() => expect(playerSwitch()?.getAttribute("aria-disabled")).toBeNull());
    await view.click(playerSwitch());
    await view.waitFor(() => expect(view.text()).toContain("This username is already taken."));
    expect(field("player-playlist")).toBeNull();
    // Another one is saved on its own.
    const input = field("player-username")!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
      input,
      "kims-tv",
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await view.settle(30);
    await view.click(button("Save login"));
    await view.waitFor(() => expect(field("player-playlist")?.value).toContain("=kims-tv&"));
  });

  it("guests have no such switch", async () => {
    await openProfile("alex");
    expect(playerSwitch()).not.toBeNull();
    await cleanup?.();
    const tom: Profile = {
      id: UserId.make("tom"),
      displayName: "Tom",
      role: "user",
      kind: "guest",
      avatarTone: "blue",
      hasPin: false,
      access: { mayRecord: false },
      createdAt: DateTime.makeUnsafe(0),
    };
    // Nor has a profile that isn't saved yet.
    for (const id of ["tom", "new"]) {
      const view = await mountWithMock(
        <ProfileDialog profiles={[tom]} me={alex} channels={[]} collections={[]} />,
        `/?dlg=profile:${id}`,
      );
      await view.waitFor(() => expect(field("profile-name")).not.toBeNull());
      expect(playerSwitch()).toBeNull();
      await view.cleanup();
    }
    cleanup = undefined;
  });

  it("opens the invite dialog from the URL", async () => {
    const view = await mountWithMock(
      <UsersSection me={alex} channels={[]} collections={[]} />,
      "/?dlg=invite",
    );
    cleanup = view.cleanup;
    await view.waitFor(() => expect(view.text()).toContain("Copy invite link"));
    expect(view.text()).toContain("Link expires");
  });
});

const addAccess = () => selectTrigger(document, "Add a source, group, channel or collection");
const addExcept = () => selectTrigger(document, "Add a group to leave out");
const startEarly = () => selectTrigger(document, "Start early");

const planAhead = () => selectTrigger(document, "Schedule series recordings ahead");
const running = () =>
  selectTrigger(document, "Keep a channel running after the last viewer leaves");
const buffer = () => selectTrigger(document, "Keep the rewind buffer after it stops");
const paused = () => selectTrigger(document, "Keep a paused show");

describe("Recording defaults", () => {
  it("saves a changed value on its own shortly after", async () => {
    const view = await mountWithMock(<RecordingSection />);
    cleanup = view.cleanup;
    await view.waitFor(() => expect(startEarly()?.disabled).toBe(false));
    await pickOption(startEarly(), "5 min");
    await view.settle(autosaveDelay + 200);
    await view.waitFor(() =>
      expect(view.server.data.household.recording.extraTime.padding.beforeMinutes).toBe(5),
    );
  });

  it("schedules series as many days ahead as picked, 8 until then", async () => {
    const view = await mountWithMock(<RecordingSection />);
    cleanup = view.cleanup;
    await view.waitFor(() => expect(planAhead()?.disabled).toBe(false));
    expect(selectedText(planAhead())).toBe("8 days");
    await pickOption(planAhead(), "14 days");
    await view.settle(autosaveDelay + 200);
    await view.waitFor(() => expect(view.server.data.household.recording.planAheadDays).toBe(14));
  });

  it("keeps live TV running and its rewind buffer as long as picked", async () => {
    const view = await mountWithMock(<RecordingSection />);
    cleanup = view.cleanup;
    await view.waitFor(() => expect(running()?.disabled).toBe(false));
    expect(view.text()).toContain("Live TV");
    expect(selectedText(running())).toBe("10 min");
    expect(selectedText(buffer())).toBe("1 h");
    expect(await optionLabels(running())).toEqual([
      "1 min",
      "5 min",
      "10 min",
      "15 min",
      "30 min",
      "1 h",
      "Until the programme ends",
    ]);
    await pickOption(running(), "Until the programme ends");
    await pickOption(buffer(), "Don’t keep");
    await view.settle(autosaveDelay + 200);
    await view.waitFor(() =>
      expect(view.server.data.household.live).toEqual({
        keepRunning: "programmeEnd",
        keepBufferMinutes: 0,
      }),
    );
  });

  it("keeps a paused show only once days are picked, leaving the rest as it was", async () => {
    const view = await mountWithMock(<RecordingSection />);
    cleanup = view.cleanup;
    await view.waitFor(() => expect(paused()?.disabled).toBe(false));
    expect(selectedText(paused())).toBe("Off");
    expect(await optionLabels(paused())).toEqual(["Off", "1 day", "3 days", "7 days", "30 days"]);
    const before = view.server.data.household.live;
    await pickOption(paused(), "7 days");
    await view.settle(autosaveDelay + 200);
    await view.waitFor(() =>
      expect(view.server.data.household.live).toEqual({ ...before, keepPausedDays: 7 }),
    );
  });
});

const quality = () => selectTrigger(document, "Quality");
const audioLanguage = () => selectTrigger(document, "Audio language");

describe("This device", () => {
  afterEach(() => {
    savePrefs({ quality: defaultPrefs.quality });
  });

  it("offers Default and says what it is now, and stores a pick as the player's own", async () => {
    savePrefs({ quality: "auto" });
    const view = await mountWithMock(<DeviceSection />);
    cleanup = view.cleanup;
    await view.waitFor(() => expect(view.text()).toContain("At home Original, away Automatic"));
    expect(selectedText(quality())).toBe("Default");
    expect(view.text()).toContain("Theme");
    expect(view.text()).toContain("Language");
    await pickOption(quality(), "Original");
    expect(readPrefs(localStorage).quality).toBe("original");
    expect(localStorage.getItem(prefKeys.quality)).toBe("original");
    expect(view.text()).not.toContain("At home Original");
  });

  it("stores the audio language, the app's language until one is picked", async () => {
    const view = await mountWithMock(<DeviceSection />);
    cleanup = view.cleanup;
    await view.waitFor(() => expect(audioLanguage()).not.toBeNull());
    expect(selectedText(audioLanguage())).toBe("App language");
    expect(await optionLabels(audioLanguage())).toEqual([
      "App language",
      "Original (first track)",
      "German",
      "English",
      "French",
      "Italian",
      "Spanish",
      "Turkish",
      "Polish",
    ]);
    await pickOption(audioLanguage(), "English");
    expect(localStorage.getItem(prefKeys.audioLanguage)).toBe("en");
    savePrefs({ audioLanguage: defaultPrefs.audioLanguage });
  });

  it("follows a change the player makes", async () => {
    const view = await mountWithMock(<DeviceSection />);
    cleanup = view.cleanup;
    await view.waitFor(() => expect(quality()).not.toBeNull());
    savePrefs({ quality: "4000" });
    await view.waitFor(() => expect(selectedText(quality())).toMatch(/^Medium/u));
  });
});

const conversions = () => selectTrigger(document, "Simultaneous picture conversions");

describe("Default quality", () => {
  it("names the server's choices as automatic and points to this device's own", async () => {
    const view = await mountWithMock(<PlaybackSection />);
    cleanup = view.cleanup;
    await view.waitFor(() => expect(selectTrigger(document, "At home")?.disabled).toBe(false));
    expect(view.text()).toContain("Default quality");
    expect(view.text()).toContain("Each device can choose its own quality under This device.");
    expect(document.querySelector('a[href="/settings/device"]')?.textContent).toBe(
      "Quality on this device",
    );
    expect(view.text()).not.toContain("Follows the server’s default");
  });

  it("limits simultaneous picture conversions: no limit first, then automatic and 1 to 10", async () => {
    const view = await mountWithMock(<PlaybackSection />);
    cleanup = view.cleanup;
    await view.waitFor(() => expect(conversions()?.disabled).toBe(false));
    expect(selectedText(conversions())).toBe("No limit");
    expect(await optionLabels(conversions())).toEqual([
      "No limit",
      "Automatic",
      ...Array.from({ length: 10 }, (_, index) => String(index + 1)),
    ]);
    await pickOption(conversions(), "2");
    await view.settle(autosaveDelay + 200);
    await view.waitFor(() =>
      expect(view.server.data.playbackSettings.pictureConversions).toBe("2"),
    );
  });
});

const props = (arg: string): OverlayComponentProps => ({
  open: true,
  overlay: { kind: "dlg", name: "pin", arg },
  onOpenChange: () => {},
});

describe("Switching profile", () => {
  it("asks for Kim's PIN, says when it is wrong, and switches with the right one", async () => {
    const view = await mountWithMock(<PinDialog {...props("kim")} />);
    cleanup = view.cleanup;
    await view.waitFor(() => expect(view.text()).toContain("Switch to Kim"));
    const input = document.querySelector<HTMLInputElement>('input[inputmode="numeric"]');
    if (input === null) throw new Error("no PIN input");
    const type = async (value: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await view.settle(60);
    };
    await type("0000");
    await view.waitFor(() => expect(view.text()).toContain("That PIN isn't right."));
    await type(mockPin);
    await view.waitFor(() =>
      expect(view.client.getQueryData(["auth", "me"])).toMatchObject({
        displayName: "Kim",
      }),
    );
  });
});
