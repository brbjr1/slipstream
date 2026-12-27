import {
  gridWindow,
  guideDays,
  programmeMarks,
  rowsByChannel,
  visibleChannels,
} from "@slipstream/domain";
import { useMemo } from "react";
import type { GuidePlace } from "../../data/channel-filter.ts";
import type { GuideFocus } from "../../data/guide-data.ts";
import { useGuideWindow, useHouseholdDays } from "../../data/hooks.ts";

/**
 * The phone guide's data, as the web's timeline has it: {@link useGuideWindow} over the
 * household's days from today, around what the grid reports in view (`focus`), opening on the
 * channel `startOn`, as rows and marks. The grid is as wide as the server's guide data reaches
 * (`GET /guide/extent`), so it never grows while the days load.
 */
export const usePhoneGuide = (
  now: number,
  focus: GuideFocus,
  startOn?: string,
  place?: GuidePlace,
) => {
  const { days, today } = useHouseholdDays(now, guideDays);
  const window = useGuideWindow(days, today, focus, startOn, place);
  const { dataEnd } = window;
  const derived = useMemo(
    () => ({
      channels: visibleChannels(window.channels),
      rows: rowsByChannel(window.programmes),
      marks: programmeMarks(window.recordings, window.conflicts, window.programmes, window.repeats),
      window: gridWindow(days, dataEnd),
    }),
    [
      window.channels,
      window.programmes,
      window.repeats,
      window.recordings,
      window.conflicts,
      days,
      dataEnd,
    ],
  );
  return {
    ...derived,
    days,
    filters: window.filters,
    filter: window.filter,
    pendingOn: window.pendingOn,
    recordings: window.recordings,
    conflicts: window.conflicts,
    loading: window.loading,
    error: window.error,
    retry: window.retry,
  };
};
