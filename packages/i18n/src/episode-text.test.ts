import { expect, it } from "vitest";
import { episodeFacts } from "./episode-text.ts";

it("names the episode and its first airing, as far as the guide knows them", () => {
  expect(
    episodeFacts({
      episode: { season: 1, episode: 8 },
      originalAirDate: { year: 2010, month: 2, day: 4 },
    }),
  ).toMatch(/^S1 E8 · First aired .*2010$/u);
  expect(episodeFacts({ originalAirDate: { year: 1972 } })).toBe("First aired 1972");
  expect(episodeFacts({ episode: { episode: 12 } })).toBe("E12");
  expect(episodeFacts({})).toBe("");
});
