import { describe, expect, it } from "vitest";
import { newStreamMemory } from "../../src/capture/resent.ts";
import { stuckClock } from "../../src/capture/stuck-clock.ts";

/** When a run whose clock jumps every `everyMs` from `fromMs` to `toMs` is ended. */
const endedAt = (memory = newStreamMemory(), everyMs = 100, fromMs = 0, toMs = 60_000) => {
  const note = stuckClock(memory, 0);
  for (let now = fromMs; now <= toMs; now += everyMs) if (note(now)) return now;
  return undefined;
};

describe("stuckClock", () => {
  it("ends a run whose clock goes on jumping", () => {
    expect(endedAt()).toBe(3000);
    expect(endedAt(newStreamMemory(), 500)).toBeUndefined();
  });

  it("leaves one splice alone, where old sound and new picture alternate for a second", () => {
    expect(endedAt(newStreamMemory(), 25, 0, 1500)).toBeUndefined();
  });

  it("leaves a stream that is always like this alone for longer each time", () => {
    const memory = newStreamMemory();
    expect([1, 2, 3, 4].map(() => endedAt(memory))).toEqual([3000, 10_000, 20_000, 40_000]);
  });

  it("starts over after a good run", () => {
    const memory = newStreamMemory();
    endedAt(memory);
    endedAt(memory);
    expect(endedAt(memory, 100, 301_000, 400_000)).toBe(304_000);
    expect(memory.clockWaitMs).toBe(10_000);
  });
});
