import { describe, expect, it } from "vitest";
import { channelFilters, filterChannels, pickChannelFilter } from "../src/index.ts";

const channel = (name: string, group?: string, favourite = false, hidden = false) => ({
  name,
  favourite,
  hidden,
  ...(group === undefined ? {} : { group }),
});
const lineup = [
  channel("ESPN", "Sports", true),
  channel("KHOU", "Local"),
  channel("A&E", "Entertainment"),
  channel("CNN", "News"),
  channel("Plain"),
  channel("Off", "Adult", true, true),
];

const names = (filter: Parameters<typeof filterChannels>[1]) =>
  filterChannels(lineup.slice(0, 5), filter).map((entry) => entry.name);

describe("channel filters", () => {
  it("offers what the visible lineup has, the usual groups first", () => {
    expect(channelFilters(lineup)).toEqual([
      "all",
      "favourites",
      "group:Local",
      "group:Sports",
      "group:News",
      "group:Entertainment",
    ]);
    expect(channelFilters([channel("Plain")])).toEqual(["all"]);
  });

  it("shows only the channels of the filter", () => {
    expect(names("all")).toHaveLength(5);
    expect(names("favourites")).toEqual(["ESPN"]);
    expect(names("group:News")).toEqual(["CNN"]);
  });

  it("goes back to all when the remembered one is gone", () => {
    const filters = channelFilters(lineup);
    expect(pickChannelFilter(filters, "group:Sports")).toBe("group:Sports");
    expect(pickChannelFilter(filters, "group:Travel")).toBe("all");
    expect(pickChannelFilter(filters, undefined)).toBe("all");
  });

  it("offers only the checked groups, and limits All to them when asked", () => {
    const visible = lineup.slice(0, 5);
    const only = { groups: ["News", "Gone"], all: "every" } as const;
    expect(channelFilters(visible, only)).toEqual(["all", "favourites", "group:News"]);
    expect(filterChannels(visible, "all", only)).toHaveLength(5);
    const limited = { ...only, all: "groups" } as const;
    expect(filterChannels(visible, "all", limited).map((entry) => entry.name)).toEqual([
      "ESPN",
      "CNN",
    ]);
    // Nothing checked that exists: every channel, not an empty guide.
    expect(filterChannels(visible, "all", { ...limited, groups: ["Gone"] })).toHaveLength(5);
  });
});
