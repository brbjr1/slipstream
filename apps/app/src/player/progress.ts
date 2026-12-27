import type { PlaybackProgress, RecordingEntry } from "@slipstream/api";
import {
  type ChannelId,
  epochMs,
  isPlayable,
  padRange,
  positionOrigin,
  progressSaveIntervalMs,
  recordingProgress,
  type RecordingId,
  type RecordingState,
} from "@slipstream/domain";
import type { PlayheadAt } from "./record-now.ts";
import type { PlayerProgress } from "./seek.ts";

/**
 * What the player stores for a recording at `at`. A recording's playlist starts at its first
 * picture, which is what `positionMillis` counts from, so the player's position is the offset
 * as it is; position and watched flag come from the domain (`recordingProgress`),
 * as on the web.
 */
export const progressAt = (
  recordingId: RecordingId,
  at: PlayerProgress,
  state: RecordingState | undefined,
): PlaybackProgress => ({
  target: { _tag: "Recording", recordingId },
  ...recordingProgress({
    positionMs: at.currentTime * 1000,
    durationMs: at.seekableDuration * 1000,
    state,
  }),
});

/**
 * What the player stores while a channel plays live: the place in this viewer's recording of
 * what is at the playhead, so it can be resumed later. Counted from that recording's first
 * picture; until the server has told it, from the oldest second the player holds. In its last minute it is watched, running or not.
 */
export const liveProgressAt = (
  recordings: readonly Pick<
    RecordingEntry,
    "id" | "channelId" | "state" | "start" | "end" | "padding" | "firstCapturedAt"
  >[],
  channelId: ChannelId,
  { atMs, capturedFromMs }: PlayheadAt,
): PlaybackProgress | undefined => {
  const [found] = recordings
    .filter((recording) => recording.channelId === channelId && isPlayable(recording))
    .map((recording) => {
      const window = padRange(recording, recording.padding);
      return { recording, start: epochMs(window.start), end: epochMs(window.end) };
    })
    .filter((window) => window.start <= atMs && atMs < window.end)
    .toSorted((a, b) => a.start - b.start);
  if (found === undefined) return undefined;
  const { recording } = found;
  const from =
    recording.firstCapturedAt === undefined
      ? Math.max(found.start, capturedFromMs ?? found.start)
      : positionOrigin(recording);
  return {
    target: { _tag: "Recording", recordingId: recording.id },
    ...recordingProgress({
      positionMs: atMs - from,
      durationMs: found.end - from,
      state: "completed",
    }),
  };
};

/** Why a save happens: the timer while playing, a pause, or the player closing. */
export type SaveReason = "tick" | "pause" | "close";

/** Decides when the player stores its position; the player reports, this calls `save`. */
export interface ProgressSaver<A extends PlayerProgress = PlayerProgress> {
  /** A progress report from the player (about every second), with the time it arrived. */
  readonly report: (at: A, now: number) => void;
  /** Playback was paused: store where it stopped. */
  readonly pause: () => void;
  /** The player closes: store the last position; nothing is stored after this. */
  readonly close: () => void;
}

/**
 * Stores the position every `everyMs` while reports arrive, on pause and on close. Nothing is
 * stored before the first report, so a player closed before it loaded never overwrites the
 * resume point with 0. The timer and a pause skip a position already stored (a paused player
 * keeps reporting the same one); closing always stores, so the screens behind refresh.
 */
export const makeProgressSaver = <A extends PlayerProgress = PlayerProgress>(
  save: (at: A, reason: SaveReason) => void,
  everyMs: number = progressSaveIntervalMs,
): ProgressSaver<A> => {
  let latest: A | undefined;
  let lastSaveAt: number | undefined;
  let savedTime: number | undefined;
  let closed = false;
  const store = (reason: SaveReason) => {
    if (closed || latest === undefined) return;
    if (reason !== "close" && latest.currentTime === savedTime) return;
    savedTime = latest.currentTime;
    save(latest, reason);
  };
  return {
    report: (at, now) => {
      if (closed) return;
      latest = at;
      if (lastSaveAt === undefined) {
        lastSaveAt = now;
        return;
      }
      if (now - lastSaveAt < everyMs) return;
      lastSaveAt = now;
      store("tick");
    },
    pause: () => store("pause"),
    close: () => {
      store("close");
      closed = true;
    },
  };
};
