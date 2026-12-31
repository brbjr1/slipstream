import { describe, expect, it } from "vitest";
import { navItemsFor } from "./nav.ts";

const places = (access: Parameters<typeof navItemsFor>[0], hasRecordings = false) =>
  navItemsFor(access, hasRecordings).map((item) => item.key);

describe("navItemsFor", () => {
  it("shows only what the profile can use", () => {
    expect(places({ mayRecord: true })).toEqual([
      "home",
      "guide",
      "recordings",
      "series",
      "settings",
    ]);
    // Watches the household's recordings, but schedules none.
    expect(places({ mayRecord: false })).toEqual(["home", "guide", "recordings", "settings"]);
    // Live TV only.
    expect(places({ mayRecord: false, ownRecordingsOnly: true })).toEqual([
      "home",
      "guide",
      "settings",
    ]);
    // The same, with recordings from when it might still record.
    expect(places({ mayRecord: false, ownRecordingsOnly: true }, true)).toContain("recordings");
  });
});
