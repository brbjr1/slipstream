import {
  type ChannelId,
  HOUR,
  type KeptShow,
  type KeptShowId,
  MINUTE,
  PlaybackState,
} from "@slipstream/domain";

import { DateTime, Schema } from "effect";
import { describe, expect, it } from "vitest";
import { channel, programme, recording } from "../../tests/fixtures.ts";
import { channelStripItems, homeModel, keptItems, onNowItems, pickHero, setupOf } from "./home.ts";

const T = Date.UTC(2026, 10, 22, 5);
const names = new Map([["f1", "Sky Sport F1"]]);

const state = (recordingId: string, positionMinutes: number, updatedAt: number, watched = false) =>
  Schema.decodeUnknownSync(PlaybackState)({
    userId: "u1",
    target: { _tag: "Recording", recordingId },
    positionMillis: positionMinutes * MINUTE,
    watched,
    updatedAt: new Date(updatedAt).toISOString(),
  });

describe("setupOf", () => {
  it("misses a source only for an admin: nobody else is told the sources", () => {
    expect(setupOf({ admin: true, sources: 0, mayRecord: true }).noSource).toBe(true);
    expect(setupOf({ admin: true, sources: 1, mayRecord: true }).noSource).toBe(false);
    expect(setupOf({ admin: false, sources: 0, mayRecord: true }).noSource).toBe(false);
  });

  it("leads to recording only who may record", () => {
    expect(setupOf({ admin: false, sources: 0, mayRecord: true }).mayRecord).toBe(true);
    expect(setupOf({ admin: false, sources: 0, mayRecord: false }).mayRecord).toBe(false);
  });
});

describe("pickHero", () => {
  const race = recording({
    id: "race",
    channelId: "f1",
    start: T,
    end: T + 2 * HOUR,
    state: "recording",
    beforeMinutes: 5,
    afterMinutes: 60,
  });
  const later = recording({ id: "later", channelId: "f1", start: T + 5 * HOUR, end: T + 6 * HOUR });
  const old = recording({
    id: "old",
    channelId: "f1",
    start: T - 9 * HOUR,
    end: T - 8 * HOUR,
    state: "completed",
  });

  it("leads with the running recording and its padded range", () => {
    expect(pickHero([later, old, race], names, T + HOUR)).toMatchObject({
      kind: "recording",
      recordingId: "race",
      channelName: "Sky Sport F1",
      capturedFrom: T - 5 * MINUTE,
      recordingUntil: T + 3 * HOUR,
    });
  });

  it("leads with the running one you started, to resume it, over one that began earlier", () => {
    const started = recording({
      id: "started",
      channelId: "f1",
      start: T + 10 * MINUTE,
      end: T + 2 * HOUR,
      state: "recording",
      positionMillis: 20 * MINUTE,
    });
    expect(pickHero([race, started], names, T + HOUR)).toMatchObject({
      recordingId: "started",
      resumeAt: T + 30 * MINUTE,
    });
    // Also when it was left at the live edge a moment ago.
    expect(pickHero([race, started], names, T + 30 * MINUTE)?.recordingId).toBe("started");
    expect(pickHero([race], names, T + HOUR)?.resumeAt).toBeUndefined();
  });

  it("falls back to the next scheduled one, then the latest finished one", () => {
    expect(pickHero([later, old], names, T)?.kind).toBe("next");
    expect(pickHero([old], names, T)?.recordingId).toBe("old");
    expect(pickHero([], names, T)).toBeUndefined();
  });
});

describe("homeModel", () => {
  it("lists unwatched positions, most recent first, with the time left", () => {
    const quali = recording({
      id: "quali",
      channelId: "f1",
      start: T - 24 * HOUR,
      end: T - 23 * HOUR,
      state: "completed",
    });
    const pate = recording({
      id: "pate",
      channelId: "f1",
      start: T - 48 * HOUR,
      end: T - 46 * HOUR,
      state: "completed",
    });
    const done = recording({
      id: "done",
      channelId: "f1",
      start: T - 50 * HOUR,
      end: T - 49 * HOUR,
      state: "completed",
    });
    const model = homeModel(
      [quali, pate, done],
      [channel("f1", "Sky Sport F1", 106)],
      [
        state("pate", 30, T - 10),
        state("quali", 15, T - 5),
        state("done", 60, T - 1, true),
        state("gone", 5, T),
      ],
      [],
      [],
      T,
    );
    expect(model.kept).toEqual([]);
    expect(
      model.continueWatching.map((item) => [item.recordingId, item.secondsLeft, item.progress]),
    ).toEqual([
      ["quali", 45 * 60, 0.25],
      ["pate", 90 * 60, 0.25],
    ]);
  });
});

describe("keptItems", () => {
  const at = DateTime.makeUnsafe;
  const show = (id: string, channelId: string, pausedAt: number): KeptShow => ({
    id: id as KeptShowId,
    channelId: channelId as ChannelId,
    title: "Tatort",
    from: at(T),
    to: at(T + 2 * HOUR),
    spot: at(T + 30 * MINUTE),
    pausedAt: at(pausedAt),
    keepUntil: at(T + 200 * HOUR),
  });

  it("lists the newest pause first with its channel and how far it was watched", () => {
    const old = show("old", "f1", T);
    // Without a guide it is called by its channel.
    const { title: _, ...untitled } = show("new", "f1", T + HOUR);
    expect(keptItems([old, untitled], names)).toEqual([
      { show: untitled, title: "Sky Sport F1", channelName: "Sky Sport F1", progress: 0.25 },
      { show: old, title: "Tatort", channelName: "Sky Sport F1", progress: 0.25 },
    ]);
  });
});

describe("onNowItems", () => {
  const f1 = channel("f1", "Sky Sport F1", 106);
  const ard = channel("ard", "Das Erste", 1);
  const hidden = channel("old", "Old", 50, true);
  const race = programme("race", "f1", T - HOUR, T + HOUR, "Race");
  const news = programme("news", "ard", T - 15 * MINUTE, T + 15 * MINUTE, "News");
  const later = programme("later", "old", T - HOUR, T + HOUR, "Later");

  it("lists what airs now on each visible channel, in channel order, with its progress", () => {
    const items = onNowItems(
      [f1, ard, hidden],
      [
        { channelId: f1.id, now: race },
        { channelId: ard.id, now: news },
        { channelId: hidden.id, now: later },
      ],
      T,
    );
    expect(items.map((item) => [item.channel.id, item.programme.id, item.progress])).toEqual([
      ["ard", "news", 0.5],
      ["f1", "race", 0.5],
    ]);
  });

  it("leaves out channels with nothing on air now", () => {
    expect(
      onNowItems([f1, ard], [{ channelId: f1.id, now: race }, { channelId: ard.id }], T + 2 * HOUR),
    ).toEqual([]);
    expect(onNowItems([f1], [], T)).toEqual([]);
  });
});

describe("channelStripItems", () => {
  const ard = channel("ard", "Das Erste", 1);
  const zdf = channel("zdf", "ZDF", 2);
  const hidden = channel("old", "Old", 3, true);
  const news = programme("news", "ard", T - 15 * MINUTE, T + 15 * MINUTE, "News");
  const film = programme("film", "ard", T + 15 * MINUTE, T + 45 * MINUTE, "Film");
  const nowNext = [{ channelId: ard.id, now: news, next: film }];

  it("lists every visible channel in order, also without guide data", () => {
    expect(channelStripItems([hidden, zdf, ard], nowNext, T)).toEqual([
      { channel: ard, now: news, next: film, progress: 0.5 },
      { channel: zdf, now: undefined, next: undefined, progress: 0 },
    ]);
  });

  it("moves on to the next programme once the one on now has ended", () => {
    expect(channelStripItems([ard], nowNext, T + 30 * MINUTE)).toEqual([
      { channel: ard, now: film, next: undefined, progress: 0.5 },
    ]);
  });
});
