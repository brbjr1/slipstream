import { describe, expect, it } from "vitest";
import { defaultPrefs, parsePrefs } from "./player-prefs.ts";

describe("parsePrefs", () => {
  it("reads stored choices", () => {
    expect(
      parsePrefs(
        '{"fit":"fill","quality":"4000","audioLanguage":"original","stats":true,"miniGuide":"grid","miniGuideOn":false,"guideFilterRow":false,"breaks":"auto"}',
      ),
    ).toEqual({
      fit: "fill",
      quality: "4000",
      audioLanguage: "original",
      stats: true,
      miniGuide: "grid",
      miniGuideOn: false,
      guideFilterRow: false,
      miniGuideFilterRow: true,
      breaks: "auto",
    });
  });

  it("keeps the default for anything missing, unknown or broken", () => {
    expect(parsePrefs(null)).toEqual(defaultPrefs);
    expect(parsePrefs("not json")).toEqual(defaultPrefs);
    expect(
      parsePrefs(
        '{"fit":"zoom","quality":"9000","audioLanguage":"xx","stats":"yes","miniGuide":"list","breaks":"never"}',
      ),
    ).toEqual(defaultPrefs);
    expect(parsePrefs('{"quality":"original"}')).toEqual({
      fit: "fill",
      quality: "original",
      audioLanguage: "app",
      stats: false,
      miniGuide: "tiles",
      miniGuideOn: true,
      guideFilterRow: true,
      miniGuideFilterRow: true,
      breaks: "ask",
    });
  });
});
