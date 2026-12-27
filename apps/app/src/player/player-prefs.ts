import {
  type AudioLanguagePreference,
  type BreakSkipMode,
  defaultAudioLanguagePreference,
  defaultBreakSkip,
  defaultFit,
  type FitMode,
  parseAudioLanguagePreference,
  parseBreakSkip,
  type QualityChoice,
  qualityChoices,
} from "@slipstream/domain";
import { persistedStore, useStore } from "../data/store.ts";

/*
 * The player's choices on this device, not the account (SPEC §7.1): Fit or Fill, the quality, the
 * audio language, the playback stats and the mini guide's look.
 */

/** The mini guide's looks: a row of channel tiles, or the guide's grid. */
export type MiniGuideView = "tiles" | "grid";

/** What the player remembers on this device. */
export interface PlayerPrefs {
  readonly fit: FitMode;
  readonly quality: QualityChoice;
  /** The audio language a stream with several plays in (Settings, the player's Options). */
  readonly audioLanguage: AudioLanguagePreference;
  /** The playback stats overlay (Options › Playback stats). */
  readonly stats: boolean;
  /** How the mini guide over live TV shows the channels. */
  readonly miniGuide: MiniGuideView;
  /** Whether Down (a swipe up on a phone) opens the mini guide at all. */
  readonly miniGuideOn: boolean;
  /** Whether the guide has its row of channel filters. */
  readonly guideFilterRow: boolean;
  /** The same row in the mini guide. */
  readonly miniGuideFilterRow: boolean;
  /** What happens at a recording's commercial breaks. */
  readonly breaks: BreakSkipMode;
}

/**
 * A fresh device: the picture fills the screen, at the server's default quality, in the app's
 * language where the stream has it, no stats.
 */
export const defaultPrefs: PlayerPrefs = {
  fit: defaultFit,
  quality: "auto",
  audioLanguage: defaultAudioLanguagePreference,
  stats: false,
  miniGuide: "tiles",
  miniGuideOn: true,
  guideFilterRow: true,
  miniGuideFilterRow: true,
  breaks: defaultBreakSkip,
};

/** Reads stored choices, keeping the default for anything missing or malformed. */
export const parsePrefs = (raw: string | null): PlayerPrefs => {
  if (raw === null) return defaultPrefs;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return defaultPrefs;
  }
  const record = typeof value === "object" && value !== null ? value : {};
  const fit = "fit" in record ? record.fit : undefined;
  const quality = "quality" in record ? record.quality : undefined;
  const stats = "stats" in record ? record.stats : undefined;
  const audioLanguage = "audioLanguage" in record ? record.audioLanguage : undefined;
  return {
    fit: fit === "fit" || fit === "fill" ? fit : defaultPrefs.fit,
    quality: qualityChoices.find((choice) => choice === quality) ?? defaultPrefs.quality,
    audioLanguage: parseAudioLanguagePreference(audioLanguage),
    stats: stats === true,
    miniGuide: "miniGuide" in record && record.miniGuide === "grid" ? "grid" : "tiles",
    miniGuideOn: !("miniGuideOn" in record && record.miniGuideOn === false),
    guideFilterRow: !("guideFilterRow" in record && record.guideFilterRow === false),
    miniGuideFilterRow: !("miniGuideFilterRow" in record && record.miniGuideFilterRow === false),
    breaks: parseBreakSkip("breaks" in record ? record.breaks : undefined),
  };
};

/** The choices on this device; the root layout loads them at start. */
export const playerPrefs = persistedStore<PlayerPrefs>({
  key: "slipstream.player",
  initial: defaultPrefs,
  parse: (raw) => parsePrefs(raw),
  serialise: (prefs) => JSON.stringify(prefs),
});

/** Changes some choices, tells every player and stores them. */
export const savePrefs = (patch: Partial<PlayerPrefs>): void =>
  playerPrefs.set({ ...playerPrefs.get(), ...patch });

/** The choices in effect, re-rendering when they change. */
export const usePlayerPrefs = (): PlayerPrefs => useStore(playerPrefs);
