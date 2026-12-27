import { HOUR, MINUTE, type PathLabels, readLibrarySort } from "@slipstream/domain";

import { DateTime } from "effect";
import { describe, expect, it } from "vitest";
import { channel, recording } from "../../tests/fixtures.ts";
import { channelShelves, dateShelves, libraryCard, libraryView, placePage } from "./library.ts";

const T = Date.UTC(2026, 10, 22, 5);
const names = new Map([["f1", "Sky Sport F1"]]);
const labels: PathLabels = {
  other: "Other",
  films: "Films",
  season: (season) => `Season ${season}`,
  episode: (episode) => `Episode ${episode}`,
  month: (year, month) => `${year}-${month}`,
  airing: (start) => new Date(DateTime.toEpochMillis(start)).toISOString(),
  film: (title) => title,
};

const qualifying = recording({
  id: "quali",
  channelId: "f1",
  start: T - 24 * HOUR,
  end: T - 23 * HOUR,
  state: "completed",
  title: "F1: Qualifying",
  folders: ["Formel 1", "2026"],
  positionMillis: 15 * MINUTE,
});
const practice = recording({
  id: "practice",
  channelId: "f1",
  start: T - 48 * HOUR,
  end: T - 47 * HOUR,
  state: "completed",
  folders: ["Formel 1", "2026"],
  watched: true,
  positionMillis: 60 * MINUTE,
});
const film = recording({
  id: "film",
  channelId: "arte",
  start: T - 30 * HOUR,
  end: T - 28 * HOUR,
  state: "incomplete",
});
const race = recording({
  id: "race",
  channelId: "f1",
  start: T,
  end: T + 2 * HOUR,
  state: "recording",
  folders: ["Formel 1", "2026"],
  watched: true,
});
const upcoming = recording({ id: "next", channelId: "f1", start: T + HOUR, end: T + 2 * HOUR });
const failed = recording({ id: "fail", channelId: "f1", start: T - HOUR, end: T, state: "failed" });
const all = [practice, film, upcoming, race, failed, qualifying];

describe("libraryView", () => {
  it("leads with what is recording and puts everything playable in its place", () => {
    const view = libraryView(all, [], labels, "all");
    expect(view.running.map((entry) => entry.id)).toEqual(["race"]);
    expect(view.groups.map((group) => [group.name, group.entries.map((e) => e.id)])).toEqual([
      ["film", ["film"]],
      ["Formel 1", ["race", "quali", "practice"]],
    ]);
    expect(view.scheduled).toBe(1);
  });

  it("resumes where the viewer stopped and starts watched or new ones from the start", () => {
    expect(libraryCard(qualifying, names, labels)).toMatchObject({
      from: "resume",
      progress: 0.25,
      secondsLeft: 45 * 60,
      channelName: "Sky Sport F1",
      label: "F1: Qualifying",
    });
    expect(libraryCard(practice, names, labels)).toMatchObject({
      from: "start",
      watched: true,
      progress: 1,
      secondsLeft: 3600,
    });
  });

  it("hides watched recordings when filtering, but never a running one", () => {
    const view = libraryView(all, [], labels, "unwatched");
    expect(view.running.map((entry) => entry.id)).toEqual(["race"]);
    expect(view.groups.flatMap((group) => group.entries.map((e) => e.id))).toEqual([
      "film",
      "race",
      "quali",
    ]);
  });

  it("has no places for a library with nothing to play", () => {
    expect(libraryView([upcoming, failed], [], labels, "all")).toEqual({
      running: [],
      groups: [],
      scheduled: 1,
    });
  });
});

const aired = (id: string, days: number, channelId = "f1") =>
  recording({
    id,
    channelId,
    start: T - days * 24 * HOUR,
    end: T - days * 24 * HOUR + HOUR,
    state: "completed",
    title: id,
  });
const idsOf = (shelves: ReturnType<typeof dateShelves>) =>
  shelves.map((shelf) => [shelf.key, shelf.entries.map((entry) => entry.id)]);

describe("shelves by day and channel", () => {
  const timeZone = "America/Chicago";
  const week = [aired("old", 30), aired("week", 7), aired("six", 6), aired("today", 0)];

  it("has a shelf per day for a week, then per month, in the household's days", () => {
    // T is 23:00 the evening before in Houston.
    const shelves = dateShelves(week, { now: T, timeZone, labels }, false);
    const order = [["today"], ["six"], ["week"], ["old"]];
    expect(idsOf(shelves).map(([, entries]) => entries)).toEqual(order);
    expect(shelves.slice(2).map((shelf) => shelf.title)).toEqual(["2026-11", "2026-10"]);
    const flipped = dateShelves(week, { now: T, timeZone, labels }, true);
    expect(idsOf(flipped).map(([, entries]) => entries)).toEqual(order.toReversed());
  });

  it("has a shelf per channel by number either way, those that are gone last", () => {
    const entries = [aired("a", 1, "gone"), aired("b", 2), aired("c", 1), aired("d", 3, "arte")];
    const channels = [channel("f1", "Sky Sport F1", 1), channel("arte", "arte", 2)];
    const shelves = (flipped: boolean) =>
      channelShelves(entries, { channels, labels }, flipped).map((shelf) => [
        shelf.title,
        shelf.entries.map((entry) => entry.id),
      ]);
    expect(shelves(false)).toEqual([
      ["Sky Sport F1", ["c", "b"]],
      ["arte", ["d"]],
      ["Other", ["a"]],
    ]);
    expect(shelves(true)).toEqual([
      ["arte", ["d"]],
      ["Sky Sport F1", ["c", "b"]],
      ["Other", ["a"]],
    ]);
  });

  it("opens a channel or a month as one page, and a show by its own key", () => {
    const context = { now: T, timeZone, channels: [channel("f1", "Sky Sport F1", 1)], labels };
    const library = { all: [...week, upcoming, qualifying, practice], collections: [] };
    const turned = readLibrarySort("title recorded date");
    const open = (key: string) => {
      const page = placePage(key, library, context, turned, undefined);
      return page && [page.group.name, page.flat.map((entry) => entry.id)];
    };
    expect(open("channel:f1")).toEqual([
      "Sky Sport F1",
      ["today", "quali", "practice", "six", "week", "old"],
    ]);
    expect(open("month:2026-10")).toEqual(["2026-10", ["old"]]);
    expect(open("channel:nope")).toBeUndefined();
    expect(placePage("formel-1", library, context, turned, undefined)?.group.entries).toHaveLength(
      2,
    );
  });
});
