import { useCallback, useEffect, useRef, useState } from "react";
import {
  breakAt,
  type BreakSkip,
  type BreakSkipMode,
  type BreakStep,
  type CommercialBreak,
  initialBreakSkip,
  playedTo,
  skipBreak,
  undoSkip,
} from "@slipstream/domain";

const noBreaks: readonly CommercialBreak[] = [];

/**
 * Skipping the commercial breaks of a recording (`@slipstream/domain` `breaks.ts`): follows
 * playback, seeks past a break by itself where this device wants that, and says what the player
 * offers: the skip while in a break, and the way back for a few seconds after one.
 */
export function useBreakSkip(input: {
  readonly breaks: readonly CommercialBreak[] | undefined;
  readonly mode: BreakSkipMode;
  /** Where playback is, ms into the recording; undefined until the stream says. */
  readonly positionMs: number | undefined;
  /** Seeks to a position, ms into the recording. */
  readonly seek: (positionMs: number) => void;
}) {
  const { breaks = noBreaks, mode, positionMs } = input;
  const state = useRef(initialBreakSkip);
  const [skipped, setSkipped] = useState<BreakSkip["skipped"]>(undefined);
  const latest = useRef(input);
  useEffect(() => {
    latest.current = input;
  });
  const take = useCallback((step: BreakStep) => {
    state.current = step.state;
    setSkipped(step.state.skipped);
    if (step.seekMs !== undefined) latest.current.seek(step.seekMs);
  }, []);
  useEffect(() => {
    if (positionMs === undefined || breaks.length === 0) return;
    take(playedTo(state.current, { breaks, mode, positionMs, now: Date.now() }));
  }, [breaks, mode, positionMs, take]);

  const at = mode === "off" || positionMs === undefined ? undefined : breakAt(breaks, positionMs);
  return {
    /** Skips the break playing now; undefined outside one. */
    skip:
      at === undefined || positionMs === undefined
        ? undefined
        : () => take(skipBreak(state.current, at, positionMs, Date.now())),
    /** The skip just made, with its way back. */
    skipped:
      skipped === undefined
        ? undefined
        : { lengthMs: skipped.lengthMs, undo: () => take(undoSkip(state.current, breaks)) },
  };
}
