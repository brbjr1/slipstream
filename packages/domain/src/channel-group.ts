import { Schema } from "effect";
import type { Channel } from "./channel.ts";

/** The group an antenna tuner's channels are in; playlists name their own. */
export const localGroup = "Local";

/**
 * Which channels a guide shows: all of them, the viewer's favourites, or one group of the
 * lineup (`group:Sports`). Everything else is left out, never dimmed.
 */
export type ChannelFilter = "all" | "favourites" | `group:${string}`;

/** Names of channel groups, as the lineup has them. */
export const GroupNames = Schema.Array(Schema.String.check(Schema.isMaxLength(200))).check(
  Schema.isMaxLength(1000),
);

/**
 * A profile's guide filters: which groups are offered, and what "All" shows. A profile without
 * them sees every group. A group a source adds later stays out until it is checked.
 */
export const GuideFilters = Schema.Struct({
  /** The checked groups; no others are offered. */
  groups: GroupNames,
  /** What "All" shows: every channel, or only the checked groups' and the favourites. */
  all: Schema.Literals(["every", "groups"]),
}).annotate({ identifier: "GuideFilters" });
export type GuideFilters = typeof GuideFilters.Type;

/** The groups most people look for, in this order; the others follow by name. */
const wellKnown = ["local", "sports", "movies", "news", "kids"];
const rank = (group: string) => {
  const index = wellKnown.indexOf(group.toLowerCase());
  return index === -1 ? wellKnown.length : index;
};

/**
 * The filters `channels` offers, of the groups `guide` checks: a filter that would show nothing
 * is not among them.
 */
export const channelFilters = (
  channels: ReadonlyArray<Pick<Channel, "favourite" | "group" | "hidden">>,
  guide?: GuideFilters,
): ReadonlyArray<ChannelFilter> => {
  const shown = channels.filter((channel) => !channel.hidden);
  const groups = [
    ...new Set(shown.flatMap((channel) => (channel.group === undefined ? [] : [channel.group]))),
  ]
    .filter((group) => guide === undefined || guide.groups.includes(group))
    .toSorted((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  return [
    "all",
    ...(shown.some((channel) => channel.favourite) ? (["favourites"] as const) : []),
    ...groups.map((group) => `group:${group}` as const),
  ];
};

/**
 * The channels a filter shows. "All" limited to checked groups that hold no channel (none
 * checked yet, or their source is gone) shows every channel: a guide is never empty by a choice.
 */
export const filterChannels = <A extends Pick<Channel, "favourite" | "group">>(
  channels: ReadonlyArray<A>,
  filter: ChannelFilter,
  guide?: GuideFilters,
): ReadonlyArray<A> => {
  if (filter !== "all") {
    return channels.filter((channel) =>
      filter === "favourites" ? channel.favourite : `group:${channel.group}` === filter,
    );
  }
  if (guide?.all !== "groups") return channels;
  const checked = (channel: A) =>
    channel.group !== undefined && guide.groups.includes(channel.group);
  return channels.some(checked)
    ? channels.filter((channel) => channel.favourite || checked(channel))
    : channels;
};

/** The remembered filter, or all once the lineup no longer offers it. */
export const pickChannelFilter = (
  filters: ReadonlyArray<ChannelFilter>,
  stored: string | undefined,
): ChannelFilter => filters.find((filter) => filter === stored) ?? "all";
