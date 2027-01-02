import { afterEach, describe, expect, it } from "vitest";
import { guestAccessLine, inviteLine, profileLine } from "./household-text.ts";
import { setLocale } from "./runtime.ts";

afterEach(() => setLocale("en"));

const access = { ownRecordingsOnly: false, mayRecord: true, maxStreams: undefined };
const lines = (sees: readonly string[], except: readonly string[]) => {
  const words = { ...access, sees, except };
  return [
    profileLine({ admin: false, restricted: true, access: words, hasPin: false }),
    guestAccessLine(words),
    inviteLine({ daysLeft: undefined, access: words }),
  ].map((line) => line.split(" · ").find((part) => /see|sieh/iu.test(part)));
};

describe("what someone sees", () => {
  it("names the groups left out, of everything or of what is picked", () => {
    expect(lines([], ["Adult"])).toEqual([
      "sees everything except Adult",
      "Sees everything except Adult",
      "sees everything except Adult",
    ]);
    expect(lines(["Local", "KiKA"], ["Adult", "Shopping"])).toEqual([
      "sees Local, KiKA except Adult, Shopping",
      "Sees Local, KiKA except Adult, Shopping",
      "sees Local, KiKA except Adult, Shopping",
    ]);
    expect(lines(["Local"], [])).toEqual(["sees Local", "Sees Local", "sees Local"]);
  });

  it("says so in German", () => {
    setLocale("de");
    expect(lines([], ["Adult"])).toEqual([
      "sieht alles außer Adult",
      "Sieht alles außer Adult",
      "sieht alles außer Adult",
    ]);
  });
});
