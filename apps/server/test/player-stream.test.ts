import type { Segment } from "@slipstream/recorder";
import { describe, expect, it } from "vitest";
import { nextSegments } from "../src/player/stream.ts";

const segment = (sequence: number, captureId = "one", startMs = sequence * 2000): Segment => ({
  captureId,
  runId: `${captureId}-run`,
  sequence,
  startMs,
  durationMs: 2000,
  bytes: 1,
  path: `${sequence}.ts`,
});
const list = [0, 1, 2, 3, 4].map((sequence) => segment(sequence));

describe("what a player is sent next", () => {
  it("starts 6 s back", () => {
    expect(nextSegments(list, undefined)).toEqual({ send: list.slice(2), ended: false });
    const moved = [...list, segment(0, "two", 10_000)];
    expect(nextSegments(moved, undefined)).toEqual({ send: moved.slice(5), ended: false });
    expect(nextSegments([], undefined)).toEqual({ send: [], ended: false });
  });

  it("goes on after the last", () => {
    expect(nextSegments(list, list[2])).toEqual({ send: list.slice(3), ended: false });
  });

  it("ends when the channel moved to another capture", () => {
    const moved = [...list, segment(0, "two", 10_000)];
    expect(nextSegments(moved, list[3])).toEqual({ send: [list[4]], ended: false });
    expect(nextSegments(moved, list[4])).toEqual({ send: [], ended: true });
  });

  it("nothing new is nothing to send", () => {
    expect(nextSegments(list, list[4])).toEqual({ send: [], ended: false });
    // What an older capture left behind is not news.
    const older = [segment(0, "zero", -2000), ...list];
    expect(nextSegments(older, list[4])).toEqual({ send: [], ended: false });
  });
});
