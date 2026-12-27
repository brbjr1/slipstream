import {
  type Channel,
  type ChannelFilter,
  channelFilters,
  filterChannels,
  pickChannelFilter,
} from "@slipstream/domain";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { usePlayerPrefs } from "../player/player-prefs.ts";
import { apiQueries } from "../api/queries.ts";
import { useApiRuntime } from "../session/session-context.ts";
import { memoryStore, persistedStore, useStore } from "./store.ts";

/** Which channels the guide and the mini guide show, remembered on this device. */
export const channelFilterStore = persistedStore<string>({
  key: "slipstream.channel-filter",
  initial: "all",
  parse: (raw) => raw ?? "all",
  serialise: (filter) => filter,
});

/** "All" shows every channel for now, whatever the profile's checked groups. */
const everyChannel = memoryStore(false);

/** Picks what every guide on this device shows. */
export const setChannelFilter = (filter: ChannelFilter): void => {
  everyChannel.set(false);
  channelFilterStore.set(filter);
};

/** Shows every channel until a filter is picked: a typed number reaches them all. */
export const showEveryChannel = (): void => {
  everyChannel.set(true);
  channelFilterStore.set("all");
};

/** The two guides; each has its own switch for the filter row (Settings › This device). */
export type GuidePlace = "guide" | "miniGuide";

/**
 * The filters the lineup and the profile's settings offer, the one in effect and the channels it
 * shows. Without its filter row a guide shows "All". `pending` until the settings are known, so
 * no channel shows that is about to go.
 */
export const useChannelFilter = (channels: readonly Channel[] | undefined, place: GuidePlace) => {
  const stored = useStore(channelFilterStore);
  const every = useStore(everyChannel);
  const prefs = usePlayerPrefs();
  const row = place === "guide" ? prefs.guideFilterRow : prefs.miniGuideFilterRow;
  const profile = useQuery(apiQueries(useApiRuntime()).myProfile());
  const pending = profile.isPending;
  const guide = profile.data?.guideFilters;
  return useMemo(() => {
    const all = pending ? [] : (channels ?? []);
    const filters = row ? channelFilters(all, guide) : (["all"] as const);
    const filter = pickChannelFilter(filters, stored);
    return {
      filters,
      filter,
      shown: filterChannels(all, filter, every ? undefined : guide),
      pending,
    };
  }, [channels, stored, every, row, pending, guide]);
};
