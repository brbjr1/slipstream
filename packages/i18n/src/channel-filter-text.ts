import type { ChannelFilter } from "@slipstream/domain";
import { m } from "./runtime.ts";

/** A guide filter's words. A playlist's group keeps the name the playlist gives it. */
export const channelFilterLabel = (filter: ChannelFilter): string =>
  filter === "all"
    ? m.guide_cat_all()
    : filter === "favourites"
      ? `★ ${m.lineup_favourites()}`
      : filter === "group:Local"
        ? m.guide_group_local()
        : filter.slice("group:".length);
