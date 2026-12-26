import {
  type Channel,
  type ChannelFilter,
  channelFilters,
  filterChannels,
  pickChannelFilter,
} from "@slipstream/domain";
import { useMemo } from "react";
import { persistedStore, useStore } from "./store.ts";

/** Which channels the guide and the mini guide show, remembered on this device. */
export const channelFilterStore = persistedStore<string>({
  key: "slipstream.channel-filter",
  initial: "all",
  parse: (raw) => raw ?? "all",
  serialise: (filter) => filter,
});

/** Picks what every guide on this device shows. */
export const setChannelFilter = (filter: ChannelFilter): void => channelFilterStore.set(filter);

/** The filters the lineup offers, the one in effect and the channels it shows. */
export const useChannelFilter = (channels: readonly Channel[] | undefined) => {
  const stored = useStore(channelFilterStore);
  return useMemo(() => {
    const all = channels ?? [];
    const filters = channelFilters(all);
    const filter = pickChannelFilter(filters, stored);
    return { filters, filter, shown: filterChannels(all, filter) };
  }, [channels, stored]);
};
