import type { RecordingEntry } from "@slipstream/api";
import {
  calendarDayNumber,
  type Channel,
  type Collection,
  epochMs,
  guideChannelOrder,
  isPlayable,
  type LibraryGroup,
  libraryGroups,
  localParts,
  newestFirst,
  padRange,
  type PathLabels,
  type RecordingId,
  renderSegment,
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

/** How the library lines up: the latest recorded show first, by day, by channel or by name. */
export type LibraryOrder = "newest" | "date" | "channel" | "az" | "za";

/** How it was last set on this device. */
export const libraryOrderStore = persistedStore<LibraryOrder>({
  key: "slipstream.library-order",
  initial: "newest",
  parse: (raw) =>
    raw === "date" || raw === "channel" || raw === "az" || raw === "za" ? raw : "newest",
  serialise: (order) => order,
});

/** The orders to choose from, in the order they are offered. */
export const libraryOrders = (): readonly {
  readonly order: LibraryOrder;
  readonly label: string;
}[] => [
  { order: "newest", label: m.recordings_order_newest() },
  { order: "date", label: m.recordings_group_date() },
  { order: "channel", label: m.recordings_group_channel() },
  { order: "az", label: m.recordings_order_az() },
  { order: "za", label: m.recordings_order_za() },
];

/** The places as `order` lines them up (by name for the orders that have no places). */
export const orderedPlaces = (
  groups: LibraryView["groups"],
  order: LibraryOrder,
): LibraryView["groups"] =>
  order === "newest" ? newestFirst(groups) : order === "za" ? groups.toReversed() : groups;

/** A titled run of recordings, newest first. */
export interface EntryShelf {
  readonly key: string;
  readonly title: string;
  readonly entries: readonly RecordingEntry[];
}

const shelvesBy = (
  entries: readonly RecordingEntry[],
  place: (entry: RecordingEntry) => { readonly key: string; readonly title: string },
): readonly EntryShelf[] => {
  const shelves = new Map<string, { key: string; title: string; entries: RecordingEntry[] }>();
  for (const entry of entries.toSorted((a, b) => epochMs(b.start) - epochMs(a.start))) {
    const { key, title } = place(entry);
    const shelf = shelves.get(key);
    if (shelf === undefined) shelves.set(key, { key, title, entries: [entry] });
    else shelf.entries.push(entry);
  }
  return [...shelves.values()];
};

/** Newest first: a shelf for each of the last seven days, then one for each month. */
export const dateShelves = (
  entries: readonly RecordingEntry[],
  now: number,
  timeZone: string,
  labels: PathLabels,
): readonly EntryShelf[] => {
  const today = calendarDayNumber(now, timeZone);
  return shelvesBy(entries, (entry) => {
    const day = calendarDayNumber(entry.start, timeZone);
    if (today - day < 7) {
      return { key: `day-${day}`, title: formatters().day(new Date(epochMs(entry.start))) };
    }
    const { year, month } = localParts(entry.start, timeZone);
    return { key: `month-${year}-${month}`, title: labels.month(year, month) };
  });
};

/** A shelf per channel in guide order; channels that are gone come last. */
export const channelShelves = (
  entries: readonly RecordingEntry[],
  channels: readonly Channel[],
  labels: PathLabels,
): readonly EntryShelf[] => {
  const ordered = channels.toSorted(guideChannelOrder);
  const names = new Map(ordered.map((channel) => [channel.id, channel.name]));
  const rank = new Map(ordered.map((channel, index) => [`channel-${channel.id}`, index]));
  const last = ordered.length;
  return shelvesBy(entries, (entry) => {
    const name = names.get(entry.channelId);
    return name === undefined
      ? { key: "channel-gone", title: labels.other }
      : { key: `channel-${entry.channelId}`, title: name };
  }).toSorted((a, b) => (rank.get(a.key) ?? last) - (rank.get(b.key) ?? last));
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
