import { describe, expect, it } from "vitest";
import { at, sampleGuide } from "../tv/guide/core/fixtures.ts";
import {
  defaultGuideConfig as config,
  focusedCell,
  type GuideAction,
  type GuideCursor,
  initialCursor,
} from "../tv/guide/core/index.ts";
import { miniStep } from "./mini-step.ts";

const guide = sampleGuide();
const now = at("06:12");
const start = initialCursor(guide, config, now);

const move = (cursor: GuideCursor | undefined, action: GuideAction, time = now) =>
  cursor === undefined ? undefined : miniStep(guide, config, cursor, action, time);
const on = (cursor: GuideCursor | undefined) =>
  cursor === undefined ? undefined : focusedCell(guide, cursor)?.programme?.id;

describe("miniStep", () => {
  it("goes to later shows and back to now, then hands over to the switch", () => {
    const later = move(start, { _tag: "Right", steps: 2 });
    expect(on(later)).toBe("ard@06:30");
    const back = move(later, { _tag: "Left", steps: 9 });
    expect(back).toEqual(start);
    expect(move(back, { _tag: "Left" })).toBeUndefined();
  });

  it("hands over at the first channel, and stays put at the last", () => {
    expect(move(start, { _tag: "Up" })).toBeUndefined();
    const last = move(start, { _tag: "Down", steps: 99 });
    expect(last?.row).toBe(guide.channels.length - 1);
    expect(move(last, { _tag: "Down" })).toBe(last);
  });

  it("never lands on a show that is over", () => {
    expect(on(move(start, { _tag: "Down" }, at("06:40")))).toBe("zdf@06:30");
    expect(on(move(start, { _tag: "DayBack" }))).toBe("ard@04:55");
  });
});
