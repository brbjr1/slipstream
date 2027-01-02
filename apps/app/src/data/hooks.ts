import { type QueryObserverResult, useQueries, useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { apiQueries } from "../api/queries.ts";
import { useApiRuntime } from "../session/session-context.ts";
import { type GuidePlace, useChannelFilter } from "./channel-filter.ts";
import { buildGuide, channelBlocks, type GuideFocus, guideReady } from "./guide-data.ts";
import { channelNames, homeModel, setupOf } from "./home.ts";
import { todoItems } from "./recording-text.ts";
import {
  type ChannelId,
  DAY,
  dayKey,
  dayOf,
  daysAround,
  epochMs,
  gridWindow,
  type GuideDay,
  guideDays,
  HOUR,
  loadedDays,
  requestWindow,
} from "@slipstream/domain";
import { householdZone } from "./zone.ts";

/** Query options bound to the signed-in profile's runtime. */
export const useApiQueries = () => {
  const runtime = useApiRuntime();
  return useMemo(() => apiQueries(runtime), [runtime]);
};

/** The home model from recordings, channels and saved positions. */
export const useHome = (now: number) => {
  const queries = useApiQueries();
  const recordings = useQuery(queries.recordings());
  const channels = useQuery(queries.channels());
  const positions = useQuery(queries.continueWatching());
  const nowNext = useQuery(queries.nowNext());
  const kept = useQuery(queries.kept());
  const setup = useSetup();
  const model = useMemo(
    () =>
      homeModel(
        recordings.data ?? [],
        channels.data ?? [],
        positions.data ?? [],
        nowNext.data ?? [],
        kept.data ?? [],
        now,
      ),
    [recordings.data, channels.data, positions.data, nowNext.data, kept.data, now],
  );
  return {
    model,
    /** The library, for what "Watch live" opens on a channel being recorded. */
    recordings: recordings.data ?? [],
    /** Whether a source is still missing that this profile may add, and whether it may record. */
    setup,
    loading: recordings.isPending || channels.isPending || setup.loading,
    /** What is on is still coming: the largest answer, so the page doesn't wait for it. */
    onNowLoading: nowNext.isPending,
    error: recordings.error ?? channels.error,
    retry: () => {
      void recordings.refetch();
      void channels.refetch();
    },
  };
};

/**
 * What the server still needs before there is anything to watch: with no source there are no
 * channels and no guide, so an admin's empty screens lead to adding one.
 */
export const useSetup = () => {
  const queries = useApiQueries();
  const sources = useQuery(queries.sources());
  const me = useQuery(queries.myProfile());
  return {
    loading: sources.isPending || me.isPending,
    ...setupOf({
      admin: me.data?.role === "admin",
      sources: sources.data?.length,
      mayRecord: me.data?.access.mayRecord !== false,
    }),
  };
};

/**
 * The days' answers in order, the first error and a retry of the failed ones: a `useQueries`
 * combine, so it changes only when a query's result does.
 */
const perDay = <A>(results: readonly QueryObserverResult<A>[]) => ({
  answers: results.map((result) => result.data),
  error: results.find((result) => result.error !== null)?.error ?? null,
  retry: () => {
    for (const result of results) if (result.error !== null) void result.refetch();
  },
});

/**
 * The guide's programmes, loaded a household day and a block of rows at a time: the ones in view
 * and, with `reach`, their neighbours. A guide of hundreds of channels is far too much for a TV
 * box to unpack whole. What was loaded before stays in the cache for the way back. A day counts
 * as loaded on a row when its entries and its repeat marks are both in ({@link loadedDays}).
 */
const useGuideParts = (
  days: readonly GuideDay[],
  day: string,
  blocks: readonly (readonly ChannelId[])[],
  block: number,
  reach: number,
) => {
  const queries = useApiQueries();
  const nearDays = useMemo(() => daysAround(days, day, reach), [days, day, reach]);
  const nearBlocks = useMemo(
    () => blocks.slice(Math.max(0, block - reach), block + reach + 1),
    [blocks, block, reach],
  );
  const programmes = useQueries({
    queries: nearBlocks.flatMap((ids) =>
      nearDays.map((near) => queries.guide(near.start, near.end, ids)),
    ),
    combine: perDay,
  });
  const repeats = useQueries({
    queries: nearDays.map((near) => queries.guideRepeats(near.start, near.end)),
    combine: perDay,
  });
  return useMemo(() => {
    /** The near days' answers, in the order of all days. */
    const ofDays = <A>(answers: readonly (A | undefined)[]) =>
      days.map((each) => answers[nearDays.indexOf(each)]);
    const marks = ofDays(repeats.answers);
    const parts = nearBlocks.map((ids, index) => {
      const from = index * nearDays.length;
      const answers = programmes.answers.slice(from, from + nearDays.length);
      return { ids, ...loadedDays(days, ofDays(answers), marks) };
    });
    const pending = new Map(
      parts.flatMap((part) => part.ids.map((id) => [id as string, part.pending] as const)),
    );
    return {
      programmes: parts.flatMap((part) => part.programmes),
      repeats: parts[0]?.repeats ?? [],
      /** The days loaded on the rows in view; all of them without any row. */
      loaded:
        parts.find((part) => part.ids === blocks[block])?.loaded ??
        new Set(days.map((each) => each.key)),
      /** The days a channel's row still waits for. */
      pendingOn: (channelId: string) => pending.get(channelId) ?? days,
      error: programmes.error ?? repeats.error,
      retry: () => {
        programmes.retry();
        repeats.retry();
      },
    };
  }, [days, nearDays, blocks, block, nearBlocks, programmes, repeats]);
};

/**
 * The household's days a guide shows, from `pick` (the phone: from today; the TV: yesterday
 * too), recomputed when the household's date changes rather than on every clock tick, so the
 * days' query keys stay stable.
 */
export const useHouseholdDays = (
  now: number,
  pick: (now: number, zone: string) => readonly GuideDay[],
) => {
  const zone = householdZone();
  const today = dayKey(now, zone);
  // oxlint-disable-next-line react-hooks/exhaustive-deps
  const days = useMemo(() => pick(now, zone), [today, zone]);
  return { days, today };
};

/**
 * What both guides read for `days`: the channels, the programmes loaded around `focus` (until it
 * is known: `today`, at the channel `startOn`), and the recordings and conflicts that mark them.
 * It stays loading until the markers are in too, so a mark never arrives after a title is
 * placed; live events refresh it all.
 */
export const useGuideWindow = (
  days: readonly GuideDay[],
  today: string,
  focus: GuideFocus,
  startOn?: string,
  place: GuidePlace = "guide",
) => {
  const queries = useApiQueries();
  const asked = requestWindow(days);
  const channels = useQuery(queries.channels());
  const { filters, filter, shown, pending } = useChannelFilter(channels.data, place);
  const extent = useQuery(queries.guideExtent());
  const blocks = useMemo(() => channelBlocks(shown), [shown]);
  const day = focus.day ?? today;
  const block = Math.min(
    focus.block ??
      Math.max(
        0,
        blocks.findIndex((ids) => ids.some((id) => id === startOn)),
      ),
    Math.max(0, blocks.length - 1),
  );
  // Once what is in view is in, and from then on (React's "adjust state while rendering"); its
  // neighbours load after it, so they never hold up the first picture.
  const [settled, setSettled] = useState(false);
  const loaded = useGuideParts(days, day, blocks, block, settled ? 1 : 0);
  const recordings = useQuery(queries.recordings());
  const conflicts = useQuery(queries.conflicts(asked.from, asked.to));
  const ready = guideReady({
    marksPending:
      channels.isPending ||
      pending ||
      recordings.isPending ||
      conflicts.isPending ||
      extent.isPending,
    loaded: loaded.loaded,
    focus: day,
    failed: loaded.error !== null,
    settled,
  });
  if (ready && !settled) setSettled(true);
  return {
    /** The channels the filter shows. */
    channels: shown,
    /** Every channel, whatever the filter. */
    allChannels: channels.data ?? [],
    filters,
    filter,
    programmes: loaded.programmes,
    repeats: loaded.repeats,
    /** The days a channel's row waits for: the grid draws skeleton cells in their stretch. */
    pendingOn: loaded.pendingOn,
    /** Where the guide data ends, epoch ms; undefined without any. */
    dataEnd: extent.data?.end === undefined ? undefined : epochMs(extent.data.end),
    recordings: recordings.data ?? [],
    conflicts: conflicts.data ?? [],
    loading: !ready,
    error: channels.error ?? loaded.error ?? recordings.error ?? extent.error,
    retry: () => {
      void channels.refetch();
      void extent.refetch();
      void recordings.refetch();
      void conflicts.refetch();
      loaded.retry();
    },
  };
};

/** The TV guide's days: yesterday too (late evening stays in reach after midnight). */
export const tvGuideDays = (now: number, zone: string): readonly GuideDay[] => [
  dayOf(now - DAY, now, zone),
  ...guideDays(now, zone),
];

/**
 * The TV guide for the cursor: {@link useGuideWindow} over yesterday and the coming days,
 * built into the cursor's guide model (today until the cursor moves).
 */
export const useGuideData = (
  now: number,
  focus: GuideFocus,
  startOn?: string,
  place?: GuidePlace,
) => {
  const { days, today } = useHouseholdDays(now, tvGuideDays);
  const window = useGuideWindow(days, today, focus, startOn, place);
  const { dataEnd } = window;
  // The whole guide's time axis, whatever part is loaded; none until there is something to show.
  const failed = window.error !== null && window.programmes.length === 0;
  const span = useMemo(
    () =>
      window.loading || failed || dataEnd === undefined ? undefined : gridWindow(days, dataEnd),
    [window.loading, failed, days, dataEnd],
  );
  const data = useMemo(
    () =>
      buildGuide(
        window.channels,
        window.programmes,
        {
          recordings: window.recordings,
          conflicts: window.conflicts,
          repeats: window.repeats,
        },
        span,
      ),
    [window.channels, window.programmes, window.repeats, window.recordings, window.conflicts, span],
  );
  return { ...window, ...data, failed };
};

/** Keeps a query's answer in the cache without re-rendering the screen that keeps it. */
const quiet = { notifyOnChangeProps: [] };

/**
 * Loads what a guide opens with while another screen shows (Home): the channels, today on the
 * first rows, and the recordings and conflicts that mark them. The guide then draws at once
 * instead of starting from its skeleton. The queries stay observed, so live events refresh them,
 * and only the channels re-render the caller. It waits for `ready`: the page showing comes first.
 */
export const useWarmGuide = (
  now: number,
  pick: (now: number, zone: string) => readonly GuideDay[],
  ready: boolean,
) => {
  const queries = useApiQueries();
  const { days, today } = useHouseholdDays(now, pick);
  const later = { ...quiet, enabled: ready };
  const asked = requestWindow(days);
  const { shown } = useChannelFilter(useQuery(queries.channels()).data, "guide");
  const first = useMemo(() => channelBlocks(shown).slice(0, 1), [shown]);
  const opening = daysAround(days, today, 0);
  useQuery({ ...queries.recordings(), ...quiet });
  useQuery({ ...queries.conflicts(asked.from, asked.to), ...later });
  useQuery({ ...queries.guideExtent(), ...later });
  useQueries({
    queries: opening.flatMap((day) =>
      first.map((ids) => ({ ...queries.guide(day.start, day.end, ids), ...later })),
    ),
  });
  useQueries({
    queries: opening.map((day) => ({ ...queries.guideRepeats(day.start, day.end), ...later })),
  });
};

/** How far conflicts are asked for: the rest of today and the two weeks after it. */
const CONFLICT_WINDOW_MS = 15 * DAY;

/**
 * The stretch "To do", Scheduled and the record sheets ask conflicts for: from the current hour,
 * {@link CONFLICT_WINDOW_MS} ahead. Fixed when the screen opens, so its query key stays stable;
 * live events refresh it.
 */
export const useConflictWindow = () =>
  useState(() => {
    const hour = Math.floor(Date.now() / HOUR) * HOUR;
    return { from: hour, to: hour + CONFLICT_WINDOW_MS };
  })[0];

/**
 * The "To do" row of Home: this profile's failed and incomplete recordings (everyone's for an
 * admin), and conflicts for an admin.
 */
export const useTodo = (now: number) => {
  const queries = useApiQueries();
  const range = useConflictWindow();
  const me = useQuery(queries.me());
  const recordings = useQuery(queries.recordings());
  const channels = useQuery(queries.channels());
  const admin = me.data?.role === "admin";
  const conflicts = useQuery({ ...queries.conflicts(range.from, range.to), enabled: admin });
  return {
    items: todoItems({
      me: me.data?.id,
      admin,
      recordings: recordings.data ?? [],
      conflicts: conflicts.data ?? [],
      now,
    }),
    entries: recordings.data ?? [],
    names: channelNames(channels.data ?? []),
  };
};
