import { describe, expect, it } from "vitest";
import { SourceId } from "../src/ids.ts";
import { applySourceConfigPatch, type SourceView, viewSourceConfig } from "../src/secrets.ts";
import type { SourceConfig } from "../src/source.ts";
import {
  channelsToRenumber,
  guideFromOf,
  keptAddresses,
  partWithProblem,
  refreshChoices,
  refreshOf,
  sourceDraftOf,
  sourceDraftProblems,
  sourceEdit,
  sourceInput,
} from "../src/source-form.ts";

const draft = { name: " tv ", playlist: "http://a/p.m3u", guide: "", limit: "4", kept: "2" };

const stored: SourceView = {
  id: SourceId.make("s1"),
  name: "TV",
  config: {
    _tag: "M3u",
    playlistUrl: { url: "http://***@a/p.m3u", hasCredentials: true },
    guideUrl: { url: "http://a/g.xml", hasCredentials: false },
  },
  refreshIntervalMinutes: 360,
  maxStreams: 2,
  headers: {},
  guideCleanup: { removeDuplicates: true, rewrites: [] },
  enabled: true,
  health: "ok",
  secretHeaderNames: [],
};

describe("source form", () => {
  it("builds a source from the form and checks its addresses", () => {
    expect(sourceInput(draft)).toMatchObject({
      name: "tv",
      maxStreams: 4,
      keptForRecordings: 2,
      config: { _tag: "M3u", playlistUrl: "http://a/p.m3u" },
    });
    expect(sourceDraftProblems({ ...draft, playlist: "nope", name: "" })).toEqual({
      name: "nameMissing",
      playlist: "urlInvalid",
    });
    expect(sourceDraftProblems({ ...draft, playlist: "" }, { playlist: "http://***@a" })).toEqual(
      {},
    );
  });

  it("opens a stored source with write-only addresses empty", () => {
    expect(sourceDraftOf(stored)).toEqual({
      type: "M3u",
      playlistFrom: "url",
      playlistFile: "",
      refresh: 360,
      guideFrom: "url",
      guideFile: "",
      startNumber: "",
      logoFrom: "playlist",
      name: "TV",
      playlist: "",
      guide: "http://a/g.xml",
      limit: "2",
      kept: "",
      newChannels: "leave",
      removeGone: false,
      goneDays: "3",
      convert: false,
      convertDays: "3",
      useSourceNumbers: false,
    });
    expect(sourceDraftOf(undefined).name).toBe("");
  });

  it("sends what happens to new and gone channels only when it is set or changed", () => {
    const opened = sourceDraftOf(stored);
    for (const sent of [sourceInput(draft), sourceEdit(stored, opened)]) {
      expect(sent).not.toHaveProperty("autoAddNew");
      expect(sent).not.toHaveProperty("removeGoneDays");
    }
    expect(sourceInput({ ...draft, newChannels: "groups" })).not.toHaveProperty("autoAddAll");
    const wanted = { newChannels: "all", removeGone: true, goneDays: "" } as const;
    const all = { autoAddNew: true, autoAddAll: true, removeGoneDays: 3 };
    expect(sourceInput({ ...draft, ...wanted })).toMatchObject(all);
    expect(sourceEdit(stored, { ...opened, ...wanted })).toMatchObject(all);
    const set = { ...stored, ...all };
    expect(sourceDraftOf(set)).toMatchObject({ ...wanted, goneDays: "3" });
    expect(sourceEdit(set, sourceDraftOf(set))).not.toHaveProperty("autoAddNew");
    expect(
      sourceEdit(set, { ...sourceDraftOf(set), newChannels: "leave", removeGone: false }),
    ).toMatchObject({ autoAddNew: false, autoAddAll: false, removeGoneDays: null });
    expect(sourceEdit(set, { ...sourceDraftOf(set), goneDays: "7" })).toMatchObject({
      removeGoneDays: 7,
    });
  });

  it("sends after how many days recordings are converted only when it is set or changed", () => {
    const opened = sourceDraftOf(stored);
    expect(sourceEdit(stored, opened)).not.toHaveProperty("convertAfterDays");
    expect(sourceEdit(stored, { ...opened, convert: true })).toMatchObject({ convertAfterDays: 3 });
    const set = { ...stored, convertAfterDays: 5 };
    expect(sourceDraftOf(set)).toMatchObject({ convert: true, convertDays: "5" });
    expect(sourceEdit(set, sourceDraftOf(set))).not.toHaveProperty("convertAfterDays");
    expect(sourceEdit(set, { ...sourceDraftOf(set), convert: false })).toMatchObject({
      convertAfterDays: null,
    });
  });

  it("takes an HDHomeRun by its address alone", () => {
    const device = { _tag: "HdHomeRun", deviceUrl: "http://10.0.0.5" };
    for (const playlist of [
      "http://10.0.0.5",
      " http://10.0.0.5/ ",
      "http://10.0.0.5/lineup.m3u",
    ]) {
      expect(sourceInput({ ...draft, playlist }).config).toEqual(device);
    }
    expect(
      sourceInput({ ...draft, playlist: "http://10.0.0.5", guide: "http://a/g.xml" }).config,
    ).toMatchObject({ _tag: "M3u" });

    // A playlist source without a guide becomes one when it is saved again.
    const lineup: SourceView = {
      ...stored,
      config: {
        _tag: "M3u",
        playlistUrl: { url: "http://10.0.0.5/lineup.m3u", hasCredentials: false },
      },
    };
    expect(sourceEdit(lineup, sourceDraftOf(lineup)).config).toMatchObject(device);
    // Its channel numbers are the broadcasters' own: on for a new one unless switched off.
    const fresh = { ...draft, playlist: "http://10.0.0.5" };
    expect(sourceInput(fresh)).toMatchObject({ useSourceNumbers: true });
    expect(sourceInput({ ...fresh, useSourceNumbers: false })).not.toHaveProperty(
      "useSourceNumbers",
    );
    expect(sourceInput(draft)).not.toHaveProperty("useSourceNumbers");
    expect(sourceEdit(stored, sourceDraftOf(stored))).not.toHaveProperty("useSourceNumbers");
    expect(sourceEdit(stored, { ...sourceDraftOf(stored), useSourceNumbers: true })).toMatchObject({
      useSourceNumbers: true,
    });
    const saved: SourceView = {
      ...stored,
      config: { _tag: "HdHomeRun", deviceUrl: { url: "http://10.0.0.5", hasCredentials: false } },
    };
    expect(sourceDraftOf(saved).playlist).toBe("http://10.0.0.5");
    expect(
      sourceEdit(saved, { ...sourceDraftOf(saved), playlist: "http://10.0.0.6" }).config,
    ).toEqual({ ...device, deviceUrl: "http://10.0.0.6", guideUrl: null, guideFile: null });
  });

  it("takes the HDHomeRun's own guide, an address or a file", () => {
    const device = { ...draft, type: "HdHomeRun", playlist: "http://10.0.0.5" } as const;
    const own = { _tag: "HdHomeRun", deviceUrl: "http://10.0.0.5" };
    // An address typed before another choice was made is not sent.
    expect(sourceInput({ ...device, guide: "http://a/g.xml" }).config).toEqual(own);
    expect(sourceInput({ ...device, guideFrom: "url", guide: " http://a/g.xml " }).config).toEqual({
      ...own,
      guideUrl: "http://a/g.xml",
    });
    expect(sourceInput({ ...device, guideFrom: "file", guideFile: " Local.xml " }).config).toEqual({
      ...own,
      guideFile: "Local.xml",
    });
    // The type chosen counts, whatever the address looks like.
    expect(sourceInput({ ...device, type: "M3u" }).config).toMatchObject({ _tag: "M3u" });

    expect(sourceDraftProblems({ ...device, guideFrom: "url" })).toEqual({ guide: "urlInvalid" });
    for (const guideFile of ["", "../secret.key", "a/b.xml", "..", ".hidden"]) {
      expect(sourceDraftProblems({ ...device, guideFrom: "file", guideFile })).toEqual({
        guideFile: "fileInvalid",
      });
    }
  });

  it("turns a playlist source into an HDHomeRun and keeps its write-only guide address", () => {
    const config = {
      _tag: "M3u",
      playlistUrl: "http://10.0.0.5",
      guideUrl: "http://a/g.xml?user=me",
    } as const;
    const source: SourceView = { ...stored, config: viewSourceConfig(config) };
    const form = { ...sourceDraftOf(source), type: "HdHomeRun" } as const;
    expect(form).toMatchObject({ guide: "", guideFrom: "url" });
    expect(keptAddresses(source, form).guide).toContain("***");
    expect(sourceDraftProblems(form, keptAddresses(source, form))).toEqual({});

    const patch = sourceEdit(source, form).config;
    if (patch === undefined) throw new Error("no config sent");
    const device = applySourceConfigPatch(config, patch);
    expect(device).toEqual({
      _tag: "HdHomeRun",
      deviceUrl: "http://10.0.0.5",
      guideUrl: "http://a/g.xml?user=me",
    });

    // Back to its own guide, and the address is gone.
    const own = sourceEdit(source, { ...form, guideFrom: "device" }).config;
    if (own === undefined || device._tag !== "HdHomeRun") throw new Error("no config sent");
    expect(applySourceConfigPatch(device, own)).toEqual({
      _tag: "HdHomeRun",
      deviceUrl: "http://10.0.0.5",
    });
  });

  it("keeps the stored playlist and removes an emptied guide on edit", () => {
    expect(sourceEdit(stored, { ...sourceDraftOf(stored), guide: "", kept: "1" })).toEqual({
      name: "TV",
      maxStreams: 2,
      keptForRecordings: 1,
      config: { _tag: "M3u", guideUrl: null },
    });
  });

  it("takes a playlist's address or file, and its guide's address, file or none", () => {
    const byFile = { ...draft, playlist: "", playlistFrom: "file" } as const;
    expect(sourceDraftProblems(byFile)).toEqual({ playlistFile: "fileInvalid" });
    expect(sourceDraftProblems({ ...byFile, playlistFile: "../x" })).toHaveProperty("playlistFile");
    const files = { ...byFile, playlistFile: "tv.m3u", guideFrom: "file", guideFile: "g.xml" };
    expect(sourceInput({ ...files, guideFrom: "file" }).config).toEqual({
      _tag: "M3u",
      playlistFile: "tv.m3u",
      guideFile: "g.xml",
    });
    expect(sourceInput({ ...draft, guide: "http://a/g", guideFrom: "none" }).config).toEqual({
      _tag: "M3u",
      playlistUrl: "http://a/p.m3u",
      noGuide: true,
    });
    // Each kind of source falls back to its own choice.
    expect(guideFromOf({ ...draft, guideFrom: "device" })).toBe("url");
    expect(guideFromOf({ ...draft, type: "HdHomeRun", guideFrom: "none" })).toBe("device");
  });

  it("edits a stored source to files and back, keeping what the form doesn't show", () => {
    const current = {
      _tag: "M3u",
      playlistUrl: "http://u:p@a/p.m3u",
      guideUrl: "http://a/g.xml",
    } as const;
    const opened = sourceDraftOf(stored);
    const saved = (view: SourceView, form: typeof opened, from: SourceConfig) =>
      applySourceConfigPatch(from, sourceEdit(view, form).config ?? { _tag: "M3u" });
    expect(saved(stored, opened, current)).toEqual(current);
    const files = saved(
      stored,
      { ...opened, playlistFrom: "file", playlistFile: "tv.m3u", guideFrom: "none" },
      current,
    );
    expect(files).toEqual({ _tag: "M3u", playlistFile: "tv.m3u", noGuide: true });
    if (files._tag === "MissingSecret") throw new Error("missing");
    const view = { ...stored, config: viewSourceConfig(files) };
    const reopened = sourceDraftOf(view);
    expect(reopened).toMatchObject({ playlistFrom: "file", guideFrom: "none" });
    expect(saved(view, reopened, files)).toEqual(files);
    expect(
      saved(
        view,
        { ...reopened, playlistFrom: "url", playlist: "http://b/p", guideFrom: "url" },
        files,
      ),
    ).toEqual({ _tag: "M3u", playlistUrl: "http://b/p" });
  });

  it("sends refresh times, numbers and logos only when they change", () => {
    expect(sourceInput(draft)).toMatchObject({ refreshIntervalMinutes: 360 });
    expect(
      sourceInput({
        ...draft,
        refresh: 0,
        guideRefresh: 60,
        startNumber: "7000",
        logoFrom: "guide",
      }),
    ).toMatchObject({
      refreshIntervalMinutes: 0,
      guideRefreshMinutes: 60,
      startNumber: 7000,
      logoFrom: "guide",
    });
    const opened = sourceDraftOf(stored);
    const same = sourceEdit(stored, opened);
    for (const field of [
      "refreshIntervalMinutes",
      "guideRefreshMinutes",
      "startNumber",
      "logoFrom",
    ]) {
      expect(same).not.toHaveProperty(field);
    }
    const numbered = { ...stored, startNumber: 7000 };
    expect(sourceEdit(numbered, { ...opened, startNumber: "" })).toMatchObject({
      startNumber: null,
    });
    expect(sourceEdit(numbered, { ...opened, startNumber: "8000" })).toMatchObject({
      startNumber: 8000,
    });
    expect(sourceDraftProblems({ ...opened, playlist: "http://a", startNumber: "7.5" })).toEqual({
      startNumber: "numberInvalid",
    });
    // The guide follows the channels until it has a time of its own; it is never left alone.
    expect(refreshOf({ refresh: 720 })).toEqual({ channels: 720, guide: 720 });
    expect(refreshOf({ refresh: 0 })).toEqual({ channels: 0, guide: 360 });
    expect(refreshChoices(45)).toEqual([45, 60, 180, 360, 720, 1440]);
    expect(refreshChoices(0)).toEqual([60, 180, 360, 720, 1440]);
  });

  it("says how many channels get new numbers, and where the first problem is", () => {
    const opened = sourceDraftOf(stored);
    const numbered = { ...stored, startNumber: 7000 };
    expect(channelsToRenumber(undefined, { ...opened, startNumber: "8000" }, 40)).toBe(0);
    expect(channelsToRenumber(stored, { ...opened, startNumber: "8000" }, 40)).toBe(40);
    expect(channelsToRenumber(numbered, { ...opened, startNumber: "7000" }, 40)).toBe(0);
    expect(channelsToRenumber(numbered, { ...opened, startNumber: "x" }, 40)).toBe(0);
    expect(partWithProblem({ guideFile: "fileInvalid", startNumber: "numberInvalid" })).toBe(
      "guide",
    );
    expect(partWithProblem({ startNumber: "numberInvalid" })).toBe("options");
    expect(partWithProblem({})).toBeUndefined();
  });
});
