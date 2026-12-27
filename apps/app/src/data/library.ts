import type { RecordingEntry } from "@slipstream/api";
import {
  calendarDayNumber,
  type Channel,
  type Collection,
  epochMs,
  type GroupPageModel,
  groupPage,
  guideChannelOrder,
  isNew,
  isPlayable,
  type LibraryGroup,
  libraryGroups,
  type LibrarySort,
  localParts,
  padRange,
  type PathLabels,
  readLibrarySort,
  type RecordingId,
  renderSegment,
  showsOldestFirst,
  writeLibrarySort,
} from "@slipstream/domain";
import { formatters, m } from "@slipstream/i18n";
import type { StartAt } from "../player/playback.ts";
import { persistedStore } from "./store.ts";

/** Which recordings the library shows: everything, or only what the viewer has not watched. */
export type LibraryFilter = "all" | "unwatched";

/** One recording as a library card. Times are epoch ms. */
export interface LibraryCard {
  readonly recordingId: RecordingId;
  readonly channelId: RecordingEntry["channelId"];
  readonly channelName: string;
  /** The big text on the thumbnail: the item of the group path ("Rennen"). */
  readonly label: string;
  readonly title: string;
  readonly start: number;
  readonly end: number;
  readonly running: boolean;
  readonly watched: boolean;
  /** Watched share of the recorded length, 0 to 1; 1 once watched. */
  readonly progress: number;
  /** Seconds left from the saved position, or the whole length before starting. */
  readonly secondsLeft: number;
  /** Where OK starts playback: the saved position when there is one, else the start. */
  readonly from: StartAt;
}

/** One recording as a card: its label, times, watched share and where playback starts. */
export const libraryCard = (
  entry: RecordingEntry,
  names: ReadonlyMap<string, string>,
  labels: PathLabels,
): LibraryCard => {
  const padded = padRange(entry, entry.padding);
  const from = epochMs(padded.start);
  const until = epochMs(padded.end);
  const length = Math.max(1, until - from);
  const position = Math.min(entry.positionMillis, length);
  const resumable = !entry.watched && position > 0;
  return {
    recordingId: entry.id,
    channelId: entry.channelId,
    channelName: names.get(entry.channelId) ?? "",
    label: renderSegment(entry.group.item, labels),
    title: entry.title,
    start: epochMs(entry.start),
    end: epochMs(entry.end),
    running: entry.state === "recording",
    watched: entry.watched,
    progress: entry.watched ? 1 : position / length,
    secondsLeft: Math.round((length - (entry.watched ? 0 : position)) / 1000),
    from: resumable ? "resume" : "start",
  };
};

/** The library on every screen (phone tiles, TV shelves), from the domain's grouping. */
export interface LibraryView {
  /** What records now, newest first: watching from the start is the point. */
  readonly running: readonly RecordingEntry[];
  /** Every place (collections first, then shows by name), its recordings newest first. */
  readonly groups: readonly LibraryGroup<RecordingEntry>[];
  /** How many recordings are scheduled. */
  readonly scheduled: number;
}

/**
 * The library view: the places of everything playable (the domain's `libraryGroups`, the same
 * as the web's), what records now, and the scheduled count. `unwatched` hides what the viewer
 * finished, but never what is still recording.
 */
export const libraryView = (
  all: readonly RecordingEntry[],
  collections: readonly Collection[],
  labels: PathLabels,
  filter: LibraryFilter,
): LibraryView => {
  const shown = all
    .filter(isPlayable)
    .filter((entry) => filter === "all" || !entry.watched || entry.state === "recording");
  return {
    running: shown
      .filter((entry) => entry.state === "recording")
      .toSorted((a, b) => epochMs(b.start) - epochMs(a.start)),
    groups: libraryGroups(shown, collections, labels),
    scheduled: all.filter((entry) => entry.state === "scheduled").length,
  };
};

/** How the library is grouped and sorted, as last set on this device. */
export const librarySortStore = persistedStore<LibrarySort>({
  key: "slipstream.library-order",
  initial: readLibrarySort(undefined),
  parse: readLibrarySort,
  serialise: writeLibrarySort,
});

/**
 * A titled run of recordings: a day, a month or a channel. Its key has a colon, which no show's
 * key has, so one page opens either.
 */
export interface EntryShelf {
  readonly key: string;
  readonly title: string;
  readonly entries: readonly RecordingEntry[];
}

const shelvesBy = (
  entries: readonly RecordingEntry[],
  oldestFirst: boolean,
  /** The title is only asked for once a shelf: writing a date is slow on a TV. */
  place: (entry: RecordingEntry) => { readonly key: string; readonly title: () => string },
): readonly EntryShelf[] => {
  const shelves = new Map<string, { key: string; title: string; entries: RecordingEntry[] }>();
  const sign = oldestFirst ? -1 : 1;
  for (const entry of entries.toSorted((a, b) => sign * (epochMs(b.start) - epochMs(a.start)))) {
    const { key, title } = place(entry);
    const shelf = shelves.get(key);
    if (shelf === undefined) shelves.set(key, { key, title: title(), entries: [entry] });
    else shelf.entries.push(entry);
  }
  return [...shelves.values()];
};

/** What shelves are made from, besides the recordings. */
export interface ShelfContext {
  readonly now: number;
  readonly timeZone: string;
  readonly channels: readonly Channel[];
  readonly labels: PathLabels;
}

/**
 * A shelf for each of the last seven days and for each month before: newest first, or `flipped`
 * the oldest first, inside a shelf too.
 */
export const dateShelves = (
  entries: readonly RecordingEntry[],
  { now, timeZone, labels }: Omit<ShelfContext, "channels">,
  flipped: boolean,
): readonly EntryShelf[] => {
  const today = calendarDayNumber(now, timeZone);
  return shelvesBy(entries, flipped, (entry) => {
    const day = calendarDayNumber(entry.start, timeZone);
    if (today - day < 7) {
      return { key: `day:${day}`, title: () => formatters().day(new Date(epochMs(entry.start))) };
    }
    const { year, month } = localParts(entry.start, timeZone);
    return { key: `month:${year}-${month}`, title: () => labels.month(year, month) };
  });
};

/**
 * A shelf per channel in guide order, or `flipped` the other way round; channels that are gone
 * come last either way. Each has its newest recording first.
 */
export const channelShelves = (
  entries: readonly RecordingEntry[],
  { channels, labels }: Pick<ShelfContext, "channels" | "labels">,
  flipped: boolean,
): readonly EntryShelf[] => {
  const guide = channels.toSorted(guideChannelOrder);
  const ordered = flipped ? guide.toReversed() : guide;
  const names = new Map(ordered.map((channel) => [channel.id, channel.name]));
  const rank = new Map(ordered.map((channel, index) => [`channel:${channel.id}`, index]));
  const last = ordered.length;
  return shelvesBy(entries, false, (entry) => {
    const name = names.get(entry.channelId);
    return name === undefined
      ? { key: "channel:", title: () => labels.other }
      : { key: `channel:${entry.channelId}`, title: () => name };
  }).toSorted((a, b) => (rank.get(a.key) ?? last) - (rank.get(b.key) ?? last));
};

/**
 * What the page of a place shows: a show or collection (the domain's `groupPage`), or everything
 * of a day, a month or a channel as one list. A list by date goes the way the library is sorted.
 */
export const placePage = (
  key: string,
  library: {
    readonly all: readonly RecordingEntry[];
    readonly collections: readonly Collection[];
  },
  context: ShelfContext,
  sort: LibrarySort,
  season: string | undefined,
): GroupPageModel<RecordingEntry> | undefined => {
  if (!key.includes(":")) {
    const page = groupPage(key, library.all, library.collections, context.labels, season);
    return page !== undefined && showsOldestFirst(sort)
      ? { ...page, flat: page.flat.toReversed() }
      : page;
  }
  const playable = library.all.filter(isPlayable);
  const shelves = key.startsWith("channel:")
    ? channelShelves(playable, context, false)
    : dateShelves(playable, context, sort.flipped.includes("date"));
  const shelf = shelves.find((each) => each.key === key);
  if (shelf === undefined) return undefined;
  const { title, entries } = shelf;
  return {
    group: {
      key,
      name: title,
      source: "title",
      collection: undefined,
      entries,
      newCount: entries.filter(isNew).length,
    },
    seasons: [],
    season: undefined,
    sections: [],
    flat: entries,
  };
};

/** The quiet line under a card: time left (or the slot while recording) and the day. */
export const cardMeta = (card: LibraryCard): string => {
  const day = formatters().day(new Date(card.start));
  if (card.running) {
    return m.recordings_slot({ start: new Date(card.start), end: new Date(card.end) });
  }
  return card.watched
    ? `${m.status_watched()} · ${day}`
    : `${m.recordings_time_left({ seconds: card.secondsLeft })} · ${day}`;
};
