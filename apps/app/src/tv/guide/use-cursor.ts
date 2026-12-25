import { useState } from "react";
import type { AppProgramme } from "../../data/guide-data.ts";
import {
  type Guide,
  type GuideConfig,
  type GuideCursor,
  hasData,
  initialCursor,
  relocate,
} from "./core/index.ts";

/**
 * Keeps the cursor on the same channel and time when the guide data changes (a refresh from a
 * live event), and starts it at "now" once the first data arrives, on `startOn`'s row when that
 * channel is there. Both happen while rendering (React's "adjust state while rendering"), so the
 * first frame with data already has a cursor.
 */
export const useCursor = (
  guide: Guide<AppProgramme>,
  config: GuideConfig,
  now: number,
  startOn?: string,
) => {
  const [cursor, setCursor] = useState<GuideCursor | undefined>(undefined);
  // The guide and config the cursor was last placed for.
  const [placedFor, setPlacedFor] = useState<
    { readonly guide: Guide<AppProgramme>; readonly config: GuideConfig } | undefined
  >(undefined);
  if (hasData(guide) && (placedFor?.guide !== guide || placedFor.config !== config)) {
    setPlacedFor({ guide, config });
    setCursor(
      cursor === undefined || placedFor === undefined
        ? initialCursor(
            guide,
            config,
            now,
            Math.max(
              0,
              guide.channels.findIndex((channel) => channel.id === startOn),
            ),
          )
        : relocate(placedFor.guide, guide, config, cursor),
    );
  }
  return [cursor, setCursor] as const;
};
