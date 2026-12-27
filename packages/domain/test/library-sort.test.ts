import { DateTime } from "effect";
import { describe, expect, it } from "vitest";
import {
  flipSort,
  isFlipped,
  libraryGroups,
  orderedShows,
  type PathLabels,
  readLibrarySort,
  writeLibrarySort,
} from "../src/index.ts";

const recording = (show: string, start: number) => ({
  group: { source: "title" as const, folders: [], item: { _tag: "Text" as const, text: show } },
  start: DateTime.makeUnsafe(start),
  state: "completed" as const,
  watched: false,
  positionMillis: 0,
});
const labels: PathLabels = {
  other: "Other",
  films: "Films",
  season: String,
  episode: String,
  month: (year, month) => `${year}-${month}`,
  airing: String,
  film: (title) => title,
};

describe("the library's order", () => {
  it("puts shows by name or by their latest recording, either way round", () => {
    const groups = libraryGroups(
      [recording("Bones", 1), recording("Alf", 2), recording("Cops", 3), recording("Bones", 4)],
      [],
      labels,
    );
    const names = (sort: string) =>
      orderedShows(groups, readLibrarySort(sort)).map((group) => group.name);
    expect(names("title recorded")).toEqual(["Bones", "Cops", "Alf"]);
    expect(names("title recorded recorded")).toEqual(["Alf", "Cops", "Bones"]);
    expect(names("title name")).toEqual(["Alf", "Bones", "Cops"]);
    expect(names("title name name")).toEqual(["Cops", "Bones", "Alf"]);
  });

  it("turns round only the order on screen, and is stored and read as it was", () => {
    const sort = flipSort(readLibrarySort("date name name"));
    expect(sort).toEqual({ by: "date", shows: "name", flipped: ["name", "date"] });
    expect(readLibrarySort(writeLibrarySort(sort))).toEqual(sort);
    expect(isFlipped(flipSort(sort))).toBe(false);
    expect(isFlipped(flipSort({ ...sort, by: "channel" }))).toBe(true);
    expect(isFlipped({ ...sort, by: "channel" })).toBe(false);
  });

  it("starts by title with the latest recorded first, and reads what older versions kept", () => {
    const first = { by: "title", shows: "recorded", flipped: [] };
    expect(readLibrarySort(undefined)).toEqual(first);
    expect(readLibrarySort("newest")).toEqual(first);
    expect(readLibrarySort("channel")).toEqual({ ...first, by: "channel" });
    expect(readLibrarySort("za")).toEqual({ by: "title", shows: "name", flipped: ["name"] });
    expect(readLibrarySort("collections")).toEqual({ ...first, shows: "name" });
  });
});
