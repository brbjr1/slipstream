import { DateTime, Order } from "effect";
import type { KeptReady, SourceStreams } from "@slipstream/api";
import { formatters, m } from "@slipstream/i18n";
import type {
  Capture,
  Channel,
  ChannelId,
  Instant,
  PlaybackSessionId,
  RecordingId,
  SourceId,
  UserId,
} from "@slipstream/domain";

/**
 * One running channel: one upstream stream, whoever shares it, or nobody while it is kept ready.
 * Names of deleted things are out.
 */
export interface StreamRow {
  readonly channelId: ChannelId;
  readonly channel: string | undefined;
  readonly viewers: readonly {
    readonly sessionId: PlaybackSessionId;
    readonly name: string | undefined;
    readonly device: string | undefined;
    readonly since: Instant;
    /** A paused show kept for them: nobody watches. */
    readonly paused: { readonly title?: string; readonly until: Instant } | undefined;
  }[];
  readonly recordings: readonly {
    readonly id: RecordingId;
    readonly title: string | undefined;
    readonly since: Instant;
  }[];
  readonly bitrateKbps: number | undefined;
  readonly reconnects: number | undefined;
}

/** A source with its streams in use; `starting` counts those for someone not named yet. */
export interface SourceBlock {
  readonly id: SourceId;
  readonly name: string;
  readonly used: number;
  readonly max: number | undefined;
  readonly rows: readonly StreamRow[];
  readonly starting: number;
}

/** What the "Right now" page shows per source, from the lists the server already keeps. */
export const sourceBlocks = (input: {
  readonly streams: readonly SourceStreams[];
  readonly captures: readonly Capture[];
  readonly keptReady: readonly KeptReady[];
  readonly channels: readonly Channel[];
  readonly profiles: readonly { readonly id: UserId; readonly displayName: string }[];
  readonly recordings: readonly { readonly id: RecordingId; readonly title: string }[];
}): readonly SourceBlock[] => {
  const channels = new Map(input.channels.map((channel) => [channel.id, channel.name]));
  const profiles = new Map(input.profiles.map((profile) => [profile.id, profile.displayName]));
  const titles = new Map(input.recordings.map((recording) => [recording.id, recording.title]));
  // A crash can leave an old capture marked as running: the newest one is today's stream.
  const captures = new Map(
    input.captures
      .toSorted(Order.mapInput(DateTime.Order, (capture: Capture) => capture.startedAt))
      .map((capture) => [capture.channelId, capture]),
  );
  return input.streams.map((source) => {
    const inUse = new Set(source.uses.map((use) => use.channelId));
    const kept = input.keptReady.filter((entry) => entry.sourceId === source.sourceId);
    const rows = [...new Set([...inUse, ...kept.map((entry) => entry.channelId)])]
      .map((channelId): StreamRow => {
        const uses = source.uses.filter((use) => use.channelId === channelId);
        const stats = captures.get(channelId)?.stats;
        return {
          channelId,
          channel: channels.get(channelId),
          viewers: uses.flatMap((use) =>
            use._tag === "Watching"
              ? [
                  {
                    sessionId: use.playbackSessionId,
                    name: use.userId === undefined ? undefined : profiles.get(use.userId),
                    device: use.deviceName,
                    since: use.since,
                    paused: use.paused,
                  },
                ]
              : [],
          ),
          recordings: uses.flatMap((use) =>
            use._tag === "Recording"
              ? [{ id: use.recordingId, title: titles.get(use.recordingId), since: use.since }]
              : [],
          ),
          bitrateKbps: stats?.bitrateKbps,
          reconnects: stats?.reconnects,
        };
      })
      .toSorted((a, b) => (a.channel ?? "").localeCompare(b.channel ?? ""));
    const used = source.counts.recording + source.counts.watching;
    return {
      id: source.sourceId,
      name: source.name,
      used,
      max: source.counts.maxStreams,
      rows,
      starting: Math.max(0, used - inUse.size),
    };
  });
};

/** "since 20:10", with the weekday when that was another day on the clock the app shows. */
export const sinceLine = (since: Instant, now: number): string => {
  const at = new Date(DateTime.toEpochMillis(since));
  const { date } = formatters();
  return m.now_since({ at, today: date(at) === date(new Date(now)) });
};
