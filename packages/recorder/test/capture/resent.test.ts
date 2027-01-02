import { describe, expect, it } from "vitest";
import { newPart } from "../../src/capture/resent.ts";

describe("newPart", () => {
  it("keeps sound without a picture, which it cannot compare", () => {
    const sound = Buffer.alloc(188, 0xff);
    sound.set([0x47, 0x41, 0x01, 0x10, 0, 0, 1, 0xc0, 0, 0, 0x80, 0x80, 5, 0x21, 0, 1, 0, 1]);
    const left = newPart(sound, { known: new Set(), until: 1e9 });
    expect(left?.file).toEqual(sound);
  });
});
