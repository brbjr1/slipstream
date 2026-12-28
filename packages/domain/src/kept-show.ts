import { Schema } from "effect";
import { ChannelId, KeptShowId } from "./ids.ts";
import { HOUR, Instant, MINUTE } from "./time.ts";

/*
 * A kept show: live TV paused for long, kept so it can be finished after its place has left the
 * rewind window (Settings › Recording › Live TV). The rules the apps and the server share.
 */

/** How far back live TV can be rewound. */
export const REWIND_WINDOW_MS = 4 * HOUR;
/** A pause this long is kept. */
export const KEEP_PAUSE_AFTER_MS = 15 * MINUTE;
/** A paused spot this close to the end of the rewind window is kept at once. */
export const KEEP_WINDOW_MARGIN_MS = 30 * MINUTE;

/** Without a programme in the guide, this much before the spot and after it is kept. */
const NO_GUIDE_BEFORE_MS = HOUR;
const NO_GUIDE_AFTER_MS = 3 * HOUR;
/** A longer programme (a camera's "all day") isn't held any further than this after the spot. */
const MAX_LEFT_MS = 6 * HOUR;
/** A kept show always has at least this much to play after the spot. */
const MIN_LEFT_MS = MINUTE;

/** One profile's paused show on one channel: the stretch kept, and the place to go on from. */
export const KeptShow = Schema.Struct({
  id: KeptShowId,
  channelId: ChannelId,
  /** Absent without a programme in the guide. */
  title: Schema.optionalKey(Schema.String),
  subtitle: Schema.optionalKey(Schema.String),
  from: Instant,
  to: Instant,
  spot: Instant,
  pausedAt: Instant,
  keepUntil: Instant,
}).annotate({ identifier: "KeptShow" });
export type KeptShow = typeof KeptShow.Type;

/** Whether a pause of live TV is worth keeping now. */
export const shouldKeepPause = (pause: {
  readonly pausedForMs: number;
  /** How long ago the paused picture was on air. */
  readonly spotAgeMs: number;
  /** The app is leaving the screen, so it can't tell later. */
  readonly background: boolean;
}): boolean =>
  pause.background ||
  pause.pausedForMs >= KEEP_PAUSE_AFTER_MS ||
  pause.spotAgeMs >= REWIND_WINDOW_MS - KEEP_WINDOW_MARGIN_MS;

/**
 * What is kept for a spot: its programme from the start, or the earliest part there is, to the
 * end plus the extra time, six hours after the spot at most.
 */
export const keptStretch = (input: {
  readonly spotMs: number;
  readonly capturedFromMs: number;
  /** The house's usual extra time after a programme. */
  readonly afterMs: number;
  readonly programme: { readonly startMs: number; readonly endMs: number } | undefined;
}): { readonly fromMs: number; readonly toMs: number } => {
  const { spotMs, programme } = input;
  const startMs = programme?.startMs ?? spotMs - NO_GUIDE_BEFORE_MS;
  const endMs =
    programme === undefined ? spotMs + NO_GUIDE_AFTER_MS : programme.endMs + input.afterMs;
  return {
    fromMs: Math.max(startMs, input.capturedFromMs),
    toMs: Math.max(Math.min(endMs, spotMs + MAX_LEFT_MS), spotMs + MIN_LEFT_MS),
  };
};
