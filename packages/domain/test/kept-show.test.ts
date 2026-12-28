import { describe, expect, it } from "vitest";
import { keptStretch, shouldKeepPause } from "../src/kept-show.ts";
import { MINUTE } from "../src/time.ts";

const min = (n: number) => n * MINUTE;

describe("shouldKeepPause", () => {
  it("keeps a pause after 15 minutes", () => {
    expect(shouldKeepPause({ pausedForMs: min(14), spotAgeMs: min(14), background: false })).toBe(
      false,
    );
    expect(shouldKeepPause({ pausedForMs: min(15), spotAgeMs: min(15), background: false })).toBe(
      true,
    );
  });

  it("keeps it at once in the background or near the end of the window", () => {
    expect(shouldKeepPause({ pausedForMs: 0, spotAgeMs: 0, background: true })).toBe(true);
    expect(shouldKeepPause({ pausedForMs: 0, spotAgeMs: min(209), background: false })).toBe(false);
    expect(shouldKeepPause({ pausedForMs: 0, spotAgeMs: min(210), background: false })).toBe(true);
  });
});

describe("keptStretch", () => {
  const programme = { startMs: min(60), endMs: min(90) };

  it("keeps the programme at the spot, with its extra time", () => {
    expect(keptStretch({ spotMs: min(70), capturedFromMs: 0, afterMs: min(1), programme })).toEqual(
      { fromMs: min(60), toMs: min(91) },
    );
  });

  it("starts at the earliest part there is", () => {
    expect(
      keptStretch({ spotMs: min(70), capturedFromMs: min(65), afterMs: 0, programme }).fromMs,
    ).toBe(min(65));
  });

  it("takes 1 hour before and 3 hours after without a guide", () => {
    expect(
      keptStretch({ spotMs: min(120), capturedFromMs: 0, afterMs: 0, programme: undefined }),
    ).toEqual({ fromMs: min(60), toMs: min(300) });
  });

  it("ends six hours after the spot in a longer programme", () => {
    const allDay = { startMs: 0, endMs: min(1440) };
    expect(
      keptStretch({ spotMs: min(60), capturedFromMs: 0, afterMs: 0, programme: allDay }),
    ).toEqual({ fromMs: 0, toMs: min(420) });
  });

  it("always leaves at least a minute to play after the spot", () => {
    expect(keptStretch({ spotMs: min(90), capturedFromMs: 0, afterMs: 0, programme }).toMs).toBe(
      min(91),
    );
  });
});
