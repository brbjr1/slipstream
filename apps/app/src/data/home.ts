import type { NowNext, RecordingEntry } from "@slipstream/api";
import {
  type Channel,
  epochMs,
  isRecorded,
  type KeptShow,
  onAirNow,
  padRange,
  playLength,
  positionOrigin,
  type PlaybackState,
  type Programme,
  type Recording,
  type RecordingId,
  visibleChannels,
} from "@slipstream/domain";

/** Why the hero shows this recording: it is running, it is next, or it is the latest. */
export type HeroKind = "recording" | "next" | "latest";

/** What the home screen leads with (design doc "TV · Home"). Times are epoch ms. */
export interface Hero {
  readonly kind: HeroKind;
  readonly recordingId: RecordingId;
  readonly channelId: Recording["channelId"];
  readonly channelName: string;
  readonly title: string;
  readonly subtitle: string | undefined;
  readonly start: number;
  readonly end: number;
  /** Earliest captured time: the start minus "start early". */
  readonly capturedFrom: number;
  /** When recording stops: the end plus "keep after". */
  readonly recordingUntil: number;
  /** While it records: when what this profile left at was on air, to resume there. */
  readonly resumeAt: number | undefined;
}

/** What an empty Home leads to. */
export interface Setup {
  /** No source yet, and this profile may add one. Only an admin is told the sources. */
  readonly noSource: boolean;
  readonly mayRecord: boolean;
}

/** What an empty Home leads to for a profile, from the sources it is told (none, but an admin). */
export const setupOf = (input: {
  readonly admin: boolean;
  readonly sources: number | undefined;
  readonly mayRecord: boolean;
}): Setup => ({ noSource: input.admin && input.sources === 0, mayRecord: input.mayRecord });

/** A row in "Continue watching". */
export interface ContinueItem {
  readonly recordingId: RecordingId;
  readonly channelId: Recording["channelId"];
  readonly channelName: string;
  readonly title: string;
  readonly start: number;
  readonly secondsLeft: number;
  /** Watched share, 0 to 1. */
  readonly progress: number;
}

/** A paused show the house kept, the first cards of "Continue watching". */
export interface KeptItem {
  readonly show: KeptShow;
  /** The programme's, else the channel's name. */
  readonly title: string;
  readonly channelName: string;
  /** Where it was paused, as a share of what was kept, 0 to 1. */
  readonly progress: number;
}

/** A card in "On now": a channel and what it airs right now. */
export interface OnNowItem {
  readonly channel: Channel;
  readonly programme: Programme;
  /** How far through the programme is, 0 to 1. */
  readonly progress: number;
}

/** A channel in the player's strip: what airs now and next, where the guide knows it. */
export interface ChannelStripItem {
  readonly channel: Channel;
  readonly now: Programme | undefined;
  readonly next: Programme | undefined;
  /** How far through the programme on now is, 0 to 1. */
  readonly progress: number;
}

/** Everything the home screens show. */
export interface HomeModel {
  readonly hero: Hero | undefined;
  readonly kept: readonly KeptItem[];
  readonly continueWatching: readonly ContinueItem[];
  readonly onNow: readonly OnNowItem[];
}

/** The recorded window in epoch ms: the programme widened by its extra time (`padRange`). */
const paddedRange = (recording: Recording) => {
  const padded = padRange(recording, recording.padding);
  return { from: epochMs(padded.start), until: epochMs(padded.end) };
};

/** When what this profile left at was on air, if it started the recording. */
const resumeAt = (recording: RecordingEntry): number | undefined =>
  recording.watched || recording.positionMillis <= 0
    ? undefined
    : positionOrigin(recording) + recording.positionMillis;

const heroOf = (
  kind: HeroKind,
  recording: RecordingEntry,
  names: ReadonlyMap<string, string>,
): Hero => {
  const { from, until } = paddedRange(recording);
  return {
    kind,
    recordingId: recording.id,
    channelId: recording.channelId,
    channelName: names.get(recording.channelId) ?? "",
    title: recording.title,
    subtitle: recording.subtitle,
    start: epochMs(recording.start),
    end: epochMs(recording.end),
    capturedFrom: from,
    recordingUntil: until,
    resumeAt: kind === "recording" ? resumeAt(recording) : undefined,
  };
};

/**
 * The hero: the running recording this profile started watching, else the one that started
 * first (the web's `initialTab`), otherwise the next scheduled one, otherwise the latest finished one; nothing when the library is empty.
 */
export const pickHero = (
  recordings: readonly RecordingEntry[],
  names: ReadonlyMap<string, string>,
  now: number,
): Hero | undefined => {
  const byStart = recordings.toSorted((a, b) => epochMs(a.start) - epochMs(b.start));
  const running = byStart.filter((recording) => recording.state === "recording");
  const lead = running.find((recording) => resumeAt(recording) !== undefined) ?? running[0];
  if (lead !== undefined) return heroOf("recording", lead, names);
  const next = byStart.find(
    (recording) => recording.state === "scheduled" && paddedRange(recording).until > now,
  );
  if (next !== undefined) return heroOf("next", next, names);
  const latest = byStart.findLast(isRecorded);
  return latest === undefined ? undefined : heroOf("latest", latest, names);
};

/**
 * "Continue watching": recordings with a saved position that are not watched yet, most
 * recently watched first, with how much is left to play.
 */
export const continueItems = (
  states: readonly PlaybackState[],
  recordings: readonly RecordingEntry[],
  names: ReadonlyMap<string, string>,
): readonly ContinueItem[] => {
  const byId = new Map(recordings.map((recording) => [recording.id as string, recording]));
  return states
    .filter((state) => !state.watched && state.target._tag === "Recording")
    .toSorted((a, b) => epochMs(b.updatedAt) - epochMs(a.updatedAt))
    .flatMap((state) => {
      const recording =
        state.target._tag === "Recording" ? byId.get(state.target.recordingId) : undefined;
      if (recording === undefined) return [];
      const length = Math.max(1, playLength(recording));
      const position = Math.min(state.positionMillis, length);
      return [
        {
          recordingId: recording.id,
          channelId: recording.channelId,
          channelName: names.get(recording.channelId) ?? "",
          title: recording.title,
          start: epochMs(recording.start),
          secondsLeft: Math.round((length - position) / 1000),
          progress: position / length,
        },
      ];
    });
};

/** The profile's kept shows, the newest pause first. */
export const keptItems = (
  shows: readonly KeptShow[],
  names: ReadonlyMap<string, string>,
): readonly KeptItem[] =>
  shows
    .toSorted((a, b) => epochMs(b.pausedAt) - epochMs(a.pausedAt))
    .map((show) => {
      const channelName = names.get(show.channelId) ?? "";
      const from = epochMs(show.from);
      return {
        show,
        title: show.title ?? channelName,
        channelName,
        progress: (epochMs(show.spot) - from) / Math.max(1, epochMs(show.to) - from),
      };
    });

/**
 * "On now", as the web's Home has it: what airs now on each visible channel, in channel order;
 * a channel with nothing on air right now is left out.
 */
export const onNowItems = (
  channels: readonly Channel[],
  nowNext: readonly NowNext[],
  now: number,
): readonly OnNowItem[] =>
  onAirNow(channels, nowNext, now).map(({ channel, programme }) => {
    const start = epochMs(programme.start);
    return { channel, programme, progress: (now - start) / (epochMs(programme.end) - start) };
  });

/** Channel id to name, for labels. */
export const channelNames = (channels: readonly Channel[]): ReadonlyMap<string, string> =>
  new Map(channels.map((channel) => [channel.id as string, channel.name]));

/** The whole home model. */
export const homeModel = (
  recordings: readonly RecordingEntry[],
  channels: readonly Channel[],
  states: readonly PlaybackState[],
  nowNext: readonly NowNext[],
  kept: readonly KeptShow[],
  now: number,
): HomeModel => {
  const names = channelNames(channels);
  return {
    hero: pickHero(recordings, names, now),
    kept: keptItems(kept, names),
    continueWatching: continueItems(states, recordings, names),
    onNow: onNowItems(channels, nowNext, now),
  };
};

/**
 * The player's channel strip: every visible channel in guide order, also those without guide
 * data. When the programme on now has ended since the server answered, the next one is on.
 */
export const channelStripItems = (
  channels: readonly Channel[],
  nowNext: readonly NowNext[],
  now: number,
): readonly ChannelStripItem[] => {
  const slots = new Map(nowNext.map((entry) => [entry.channelId, entry]));
  return visibleChannels(channels).map((channel) => {
    const slot = slots.get(channel.id);
    const airing = [slot?.now, slot?.next].find(
      (programme) =>
        programme !== undefined && epochMs(programme.start) <= now && epochMs(programme.end) > now,
    );
    const next = slot?.next;
    return {
      channel,
      now: airing,
      next: next !== undefined && epochMs(next.start) > now ? next : undefined,
      progress:
        airing === undefined
          ? 0
          : (now - epochMs(airing.start)) / (epochMs(airing.end) - epochMs(airing.start)),
    };
  });
};
