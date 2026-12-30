import { describe, expect, it } from "vitest";
import { defaultPlanAheadDays, planAheadChoicesWith } from "../src/index.ts";

describe("planAheadChoicesWith", () => {
  it("offers the default, and a value saved outside the steps in its place", () => {
    expect(planAheadChoicesWith(defaultPlanAheadDays)).toEqual([3, 5, 8, 10, 14, 21]);
    expect(planAheadChoicesWith(12)).toEqual([3, 5, 8, 10, 12, 14, 21]);
  });
});
