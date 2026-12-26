import type { Channel } from "./channel.ts";

/** The group an antenna tuner's channels are in; playlists name their own. */
export const localGroup = "Local";

/**
 * Which channels a guide shows: all of them, the viewer's favourites, or one group of the
 * lineup (`group:Sports`). Everything else is left out, never dimmed.
 */
export type ChannelFilter = "all" | "favourites" | `group:${string}`;

/** The groups most people look for, in this order; the others follow by name. */
const wellKnown = ["local", "sports", "movies", "news", "kids"];
const rank = (group: string) => {
  const index = wellKnown.indexOf(group.toLowerCase());
  return index === -1 ? wellKnown.length : index;
};

/** The filters `channels` offers: a filter that would show nothing is not among them. */
export const channelFilters = (
  channels: ReadonlyArray<Pick<Channel, "favourite" | "group" | "hidden">>,
): ReadonlyArray<ChannelFilter> => {
  const shown = channels.filter((channel) => !channel.hidden);
  const groups = [
    ...new Set(shown.flatMap((channel) => (channel.group === undefined ? [] : [channel.group]))),
  ].toSorted((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  return [
    "all",
    ...(shown.some((channel) => channel.favourite) ? (["favourites"] as const) : []),
    ...groups.map((group) => `group:${group}` as const),
  ];
};

/** The channels a filter shows. */
export const filterChannels = <A extends Pick<Channel, "favourite" | "group">>(
  channels: ReadonlyArray<A>,
  filter: ChannelFilter,
): ReadonlyArray<A> =>
  filter === "all"
    ? channels
    : channels.filter((channel) =>
        filter === "favourites" ? channel.favourite : `group:${channel.group}` === filter,
      );

/** The remembered filter, or all once the lineup no longer offers it. */
export const pickChannelFilter = (
  filters: ReadonlyArray<ChannelFilter>,
  stored: string | undefined,
): ChannelFilter => filters.find((filter) => filter === stored) ?? "all";
