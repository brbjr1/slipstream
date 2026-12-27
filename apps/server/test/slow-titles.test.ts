import { describe, expect, it } from "vitest";
import { runInTime } from "../src/rules/slow-titles.ts";

const guide = Array.from({ length: 30_000 }, (_, n) => `Evening News: Weather and Sports ${n}`);

describe("patterns on the guide", () => {
  it("lets ordinary ones through", () => {
    expect(runInTime([/^(?<series>.+?): (?<episode>.+)$/iu, /Folge \d+/u], guide)).toBe(true);
  });

  it("stops a slow one, also within one title", () => {
    const start = performance.now();
    expect(runInTime([/^.*.*.*!/iu], guide)).toBe(false);
    expect(runInTime([/^(.?){60}!/iu], ["a".repeat(300)])).toBe(false);
    expect(performance.now() - start).toBeLessThan(3000);
  });

  it("gives many patterns one limit together", () => {
    const start = performance.now();
    expect(runInTime(Array(50).fill(/^.*.*.*!/iu), guide)).toBe(false);
    expect(performance.now() - start).toBeLessThan(2000);
  });
});
