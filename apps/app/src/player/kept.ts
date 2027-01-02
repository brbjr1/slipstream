import type { ContinueKept } from "@slipstream/api";
import { epochMs, type KeptShow, type KeptShowId, shouldKeepPause } from "@slipstream/domain";
import { isAtLive, liveTarget, type PlayerProgress } from "./seek.ts";

/*
 * "Keep a paused show" in the player: live TV paused for long is reported to the server, which
 * keeps the show, and Play asks it how to go on.
 */

/** How long after the server could not be reached a pause is reported again, ms. */
const RETRY_MS = 60_000;
/** A request without an answer for this long failed; React Native itself waits for ever. */
const ANSWER_MS = 5000;
/** How long Play asks the server how to go on (the network may just be waking up), and how often. */
const ASK_FOR_MS = 15_000;
const ASK_EVERY_MS = 1000;

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const inTime = <A>(request: Promise<A>): Promise<A> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("no answer")), ANSWER_MS);
    request.then(resolve, reject).finally(() => clearTimeout(timer));
  });

/** Follows the pauses of one live channel. Times are epoch ms. */
export interface PauseKeeper {
  /** Paused at `now`; what is on screen was on air at `spotMs`. */
  readonly paused: (spotMs: number, now: number) => void;
  /**
   * Another place was picked while paused. Inside a show already kept it becomes the show's
   * place; anywhere else a new pause starts there and the kept show waits on Home.
   */
  readonly moved: (spotMs: number, now: number) => void;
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
    show?: KeptShow | null;
    retryAt: number;
  }
  let pause: Pause | undefined;
  let answer: Promise<"live" | KeptShow> | undefined;

  const keep = (now: number, background: boolean) => {
    const current = pause;
    if (current === undefined || current.kept !== undefined || now < current.retryAt) return;
    const pausedForMs = now - current.at;
    if (!shouldKeepPause({ pausedForMs, spotAgeMs: now - current.spotMs, background })) return;
    current.kept = inTime(io.keep(current.spotMs)).then(
      (show) => (current.show = show),
      () => {
        current.kept = undefined;
        current.retryAt = now + RETRY_MS;
        return null;
      },
    );
  };

  const goOn = async (kept: Pause["kept"]): Promise<"live" | KeptShow> => {
    const show = await kept;
    if (show === undefined || show === null) return "live";
    const until = Date.now() + ASK_FOR_MS;
    do {
      const next = await inTime(io.continue(show.id)).catch(() => undefined);
      if (next !== undefined) return next._tag === "Kept" ? next.show : "live";
      await wait(ASK_EVERY_MS);
    } while (Date.now() < until);
    // Offline: what the player still has, then live. The show waits on Home.
    return "live";
  };

  return {
    paused: (spotMs, now) => {
      pause = { spotMs, at: now, retryAt: 0 };
      answer = undefined;
    },
    moved: (spotMs, now) => {
      if (pause === undefined) return;
      if (pause.kept === undefined) {
        pause.spotMs = spotMs;
        return;
      }
      const { show, at } = pause;
      const inside =
        show !== undefined &&
        show !== null &&
        spotMs >= epochMs(show.from) &&
        spotMs < epochMs(show.to);
      pause = { spotMs, at: inside ? at : now, retryAt: 0 };
      if (inside) keep(now, false);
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

/** Whether a kept show still on air (until `endMs`) plays at live: it is plain live TV then. */
export const caughtUpWithLive = (
  progress: PlayerProgress | undefined,
  now: number,
  endMs: number,
): boolean =>
  progress !== undefined && progress.seekableDuration > 0 && now < endMs && isAtLive(progress);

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
