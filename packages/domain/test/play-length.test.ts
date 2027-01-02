import { DateTime, Schema } from "effect";
import { describe, expect, it } from "vitest";
import {
  MINUTE,
  Padding,
  playLength,
  type RecordingProblem,
  type RecordingState,
} from "../src/index.ts";

const START = Date.UTC(2027, 0, 1, 20);
const at = (minutes: number) => DateTime.makeUnsafe(START + minutes * MINUTE);
const gap = (from: number, to: number): RecordingProblem => ({
  _tag: "Gap",
  range: { start: at(from), end: at(to) },
});
/** An hour with five minutes of extra time before it. */
const hour = (state: RecordingState, problems: readonly RecordingProblem[] = []) => ({
  state,
  problems,
  start: at(0),
  end: at(60),
  padding: Schema.decodeUnknownSync(Padding)({ beforeMinutes: 5, afterMinutes: 0 }),
});

describe("how long a recording plays", () => {
  it("is its padded window when nothing is missing", () => {
    expect(playLength(hour("completed"))).toBe(65 * MINUTE);
  });

  it("leaves a missing beginning and gaps out of a finished one", () => {
    expect(playLength(hour("incomplete", [gap(-5, 12)]))).toBe(48 * MINUTE);
    expect(playLength(hour("incomplete", [gap(-5, 12), gap(20, 22)]))).toBe(46 * MINUTE);
  });

  it("runs from the first picture to the end while it records", () => {
    const running = { ...hour("recording", [gap(20, 22)]), firstCapturedAt: at(10) };
    expect(playLength(running)).toBe(50 * MINUTE);
  });
});
