import { describe, expect, it } from "vitest";
import {
  type BreakSkip,
  type BreakSkipMode,
  breakAt,
  type CommercialBreak,
  initialBreakSkip,
  parseBreakSkip,
  playedTo,
  SKIP_UNDO_MS,
  skipBreak,
  undoSkip,
} from "../src/index.ts";

const sure: CommercialBreak = {
  startMs: 50_000,
  endMs: 250_000,
  sure: { startMs: 60_000, endMs: 240_000 },
};
const guess: CommercialBreak = { startMs: 600_000, endMs: 720_000 };
const breaks = [sure, guess];

/** Where playback seeks to when it moves from one position to the next. */
const move = (from: number, to: number, mode: BreakSkipMode = "auto", state?: BreakSkip) =>
  playedTo(
    { ...(state ?? initialBreakSkip), seenMs: from },
    { breaks, mode, positionMs: to, now: 0 },
  );

describe("breakAt", () => {
  it("finds the break a position is in, until it is as good as over", () => {
    expect(breakAt(breaks, 49_999)).toBeUndefined();
    expect(breakAt(breaks, 50_000)).toBe(sure);
    expect(breakAt(breaks, 249_000)).toBeUndefined();
    expect(breakAt(breaks, 650_000)).toBe(guess);
  });
});

describe("playedTo", () => {
  it("skips a break that playback runs into, and offers the way back for a while", () => {
    const { state, seekMs } = move(49_500, 50_500);
    expect(seekMs).toBe(250_000);
    expect(state.skipped).toEqual({ backMs: 50_500, lengthMs: 199_500, until: SKIP_UNDO_MS });
    const later = playedTo(state, { breaks, mode: "auto", positionMs: 249_000, now: SKIP_UNDO_MS });
    expect(later.state.skipped).toBeUndefined();
  });

  it("only skips by itself when asked to, then also a break only one scan found", () => {
    expect(move(49_500, 50_500, "ask").seekMs).toBeUndefined();
    expect(move(49_500, 50_500, "off").seekMs).toBeUndefined();
    expect(move(599_500, 600_500).seekMs).toBe(720_000);
  });

  it("skips a break skipped forward into, and plays one gone back to or resumed inside", () => {
    expect(move(45_000, 55_000).seekMs).toBe(250_000);
    expect(move(300_000, 70_000).seekMs).toBeUndefined();
    const opened = { breaks, mode: "auto", positionMs: 60_500, now: 0 } as const;
    expect(playedTo(initialBreakSkip, opened).seekMs).toBeUndefined();
  });
});

describe("undoSkip", () => {
  it("goes back to where the skip was made and leaves the break alone after", () => {
    const back = undoSkip(move(49_500, 50_500).state, breaks);
    expect(back.seekMs).toBe(50_500);
    // The seek may land a little before the break and run into it again.
    expect(move(49_500, 50_500, "auto", back.state).seekMs).toBeUndefined();
  });

  it("returns into the middle of a break skipped by hand", () => {
    const { state, seekMs } = skipBreak(initialBreakSkip, guess, 650_000, 0);
    expect(seekMs).toBe(720_000);
    expect(undoSkip(state, breaks).seekMs).toBe(650_000);
  });
});

describe("parseBreakSkip", () => {
  it("reads a stored choice and asks for anything else", () => {
    expect(parseBreakSkip("auto")).toBe("auto");
    expect(parseBreakSkip("sometimes")).toBe("ask");
    expect(parseBreakSkip(null)).toBe("ask");
  });
});
