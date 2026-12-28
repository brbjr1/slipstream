import type { ContinueKept } from "@slipstream/api";
import { type KeptShow, type KeptShowId, shouldKeepPause } from "@slipstream/domain";
import { liveTarget, type PlayerProgress } from "./seek.ts";

/*
 * "Keep a paused show" in the player: live TV paused for long is reported to the server, which
 * keeps the show, and Play asks it how to go on.
 */

/** How long after the server could not be reached a pause is reported again, ms. */
const RETRY_MS = 60_000;

/** Follows the pauses of one live channel. Times are epoch ms. */
export interface PauseKeeper {
  /** Paused at `now`; what is on screen was on air at `spotMs`. */
  readonly paused: (spotMs: number, now: number) => void;
  /** Another place was picked while paused; a show already kept stays as it is. */
  readonly moved: (spotMs: number) => void;
  /** Time went by. */
  readonly tick: (now: number) => void;
  /** The app leaves the screen, where no timer runs. */
  readonly background: (now: number) => void;
  /** Play: go on live as it is, or with the kept show. */
  readonly played: () => Promise<"live" | KeptShow>;
}

/** `keep` answers `null` where the house keeps no paused shows. */
export const makePauseKeeper = (io: {
  readonly keep: (spotMs: number) => Promise<KeptShow | null>;
  readonly continue: (id: KeptShowId) => Promise<ContinueKept>;
}): PauseKeeper => {
  interface Pause {
    spotMs: number;
    readonly at: number;
    kept?: Promise<KeptShow | null> | undefined;
    retryAt: number;
  }
  let pause: Pause | undefined;
  let answer: Promise<"live" | KeptShow> | undefined;

  const keep = (now: number, background: boolean) => {
    const current = pause;
    if (current === undefined || current.kept !== undefined || now < current.retryAt) return;
    const pausedForMs = now - current.at;
    if (!shouldKeepPause({ pausedForMs, spotAgeMs: now - current.spotMs, background })) return;
    current.kept = io.keep(current.spotMs).catch(() => {
      current.kept = undefined;
      current.retryAt = now + RETRY_MS;
      return null;
    });
  };

  const goOn = async (kept: Pause["kept"]): Promise<"live" | KeptShow> => {
    const show = await kept;
    if (show === undefined || show === null) return "live";
    // Offline, or the show is gone: live is what there is.
    const next = await io.continue(show.id).catch(() => undefined);
    return next?._tag === "Kept" ? next.show : "live";
  };

  return {
    paused: (spotMs, now) => {
      pause = { spotMs, at: now, retryAt: 0 };
      answer = undefined;
    },
    moved: (spotMs) => {
      if (pause !== undefined) pause.spotMs = spotMs;
    },
    tick: (now) => keep(now, false),
    background: (now) => keep(now, true),
    played: () => {
      answer ??= goOn(pause?.kept);
      pause = undefined;
      return answer;
    },
  };
};

/**
 * Where live starts after a kept show, in seconds into the playlist: the start of the programme
 * on air (`programmeStartMs`), or the earliest part there is; at live without one in the guide.
 */
export const programmeStartTarget = (
  progress: PlayerProgress,
  now: number,
  programmeStartMs: number | undefined,
): number => {
  const live = liveTarget(progress);
  if (programmeStartMs === undefined || !Number.isFinite(progress.seekableDuration)) return live;
  const start = progress.seekableDuration - (now - programmeStartMs) / 1000;
  return Math.min(live, Math.max(0, start));
};
