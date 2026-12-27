import { DateTime } from "effect";
import { describe, expect, it } from "vitest";
import { deletedWith, type RecordingState } from "../src/index.ts";

const recording = (state: RecordingState, watched = false, protectedOne = false) => ({
  group: { source: "title" as const, folders: [], item: { _tag: "Text" as const, text: "Show" } },
  start: DateTime.makeUnsafe(0),
  state,
  watched,
  positionMillis: 0,
  protected: protectedOne,
});

describe("deletedWith", () => {
  it("keeps protected recordings and whatever is running or still to come", () => {
    const seen = recording("completed", true);
    const unseen = recording("completed");
    const damaged = recording("incomplete");
    const all = [
      seen,
      unseen,
      damaged,
      recording("completed", true, true),
      recording("recording", true),
      recording("scheduled", true),
    ];
    expect(deletedWith(all, "watched")).toEqual([seen]);
    expect(deletedWith(all, "all")).toEqual([seen, unseen, damaged]);
  });
});
