import { Schema } from "effect";

/*
 * Commercial breaks in a finished recording. The server finds them (`recordings/breaks.ts`) and
 * the recording stays whole: a player offers to jump to a break's end, or jumps by itself.
 * Positions are milliseconds into the recording as it plays.
 */

const Position = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/** One commercial break. */
export const CommercialBreak = Schema.Struct({
  startMs: Position,
  endMs: Position,
  /**
   * The part both ways of looking for breaks call commercials: only this is skipped without
   * asking. Absent when just one of them found the break.
   */
  sure: Schema.optionalKey(Schema.Struct({ startMs: Position, endMs: Position })),
}).annotate({ identifier: "CommercialBreak" });
export type CommercialBreak = typeof CommercialBreak.Type;

/** What a player does at a break: offer to skip it, skip it by itself, or nothing. */
export const breakSkipModes = ["ask", "auto", "off"] as const;
export type BreakSkipMode = (typeof breakSkipModes)[number];

/** A fresh device asks. */
export const defaultBreakSkip: BreakSkipMode = "ask";

/** Reads a stored choice; anything unknown is the default. */
export const parseBreakSkip = (value: unknown): BreakSkipMode =>
  breakSkipModes.find((mode) => mode === value) ?? defaultBreakSkip;

/** With less than this left of a break there is nothing worth skipping, ms. */
const TAIL_MS = 2000;

/** Playback moves less than this between two looks; anything more was a seek, ms. */
const STEP_MS = 5000;

/** How long the way back is offered after a skip, ms. */
export const SKIP_UNDO_MS = 8000;

/** What a player remembers about breaks while it plays one recording. */
export interface BreakSkip {
  /** Where playback was last seen. */
  readonly seenMs: number | undefined;
  /** The skip that can still be taken back: where to, and how much was skipped. */
  readonly skipped:
    | { readonly backMs: number; readonly lengthMs: number; readonly until: number }
    | undefined;
  /** Starts of the breaks someone went back to: they play. */
  readonly kept: readonly number[];
}

/** A recording just opened. */
export const initialBreakSkip: BreakSkip = { seenMs: undefined, skipped: undefined, kept: [] };

/** What a step leads to: the new state, and where to seek, if anywhere. */
export interface BreakStep {
  readonly state: BreakSkip;
  readonly seekMs?: number;
}

/** The break at `positionMs`, unless it is as good as over: what "Skip commercials" skips. */
export const breakAt = (
  breaks: readonly CommercialBreak[],
  positionMs: number,
): CommercialBreak | undefined =>
  breaks.find((at) => positionMs >= at.startMs && positionMs < at.endMs - TAIL_MS);

/** Skips from `fromMs` to the end of `at`, a break or the sure part of one. */
export const skipBreak = (
  state: BreakSkip,
  at: { readonly endMs: number },
  fromMs: number,
  now: number,
): BreakStep => ({
  state: {
    ...state,
    seenMs: at.endMs,
    skipped: { backMs: fromMs, lengthMs: at.endMs - fromMs, until: now + SKIP_UNDO_MS },
  },
  seekMs: at.endMs,
});

/** Takes the last skip back, and leaves that break alone from then on. */
export const undoSkip = (state: BreakSkip, breaks: readonly CommercialBreak[]): BreakStep => {
  const { skipped } = state;
  if (skipped === undefined) return { state };
  const at = breakAt(breaks, skipped.backMs);
  return {
    state: {
      seenMs: skipped.backMs,
      skipped: undefined,
      kept: at === undefined ? state.kept : [...state.kept, at.startMs],
    },
    seekMs: skipped.backMs,
  };
};

/**
 * Playback got to `positionMs`. With `auto`, the sure part of a break is skipped when playback
 * runs into it; one that was seeked or resumed into plays, as does one someone went back to.
 */
export const playedTo = (
  state: BreakSkip,
  input: {
    readonly breaks: readonly CommercialBreak[];
    readonly mode: BreakSkipMode;
    readonly positionMs: number;
    readonly now: number;
  },
): BreakStep => {
  const { breaks, mode, positionMs, now } = input;
  const before = state.seenMs;
  const next: BreakSkip = {
    ...state,
    seenMs: positionMs,
    skipped: state.skipped !== undefined && now < state.skipped.until ? state.skipped : undefined,
  };
  const at = mode === "auto" ? breakAt(breaks, positionMs) : undefined;
  const sure = at?.sure;
  const ranInto =
    sure !== undefined &&
    before !== undefined &&
    before < sure.startMs &&
    positionMs >= sure.startMs &&
    positionMs - before < STEP_MS;
  return at !== undefined && ranInto && !state.kept.includes(at.startMs)
    ? skipBreak(next, sure, sure.startMs, now)
    : { state: next };
};
