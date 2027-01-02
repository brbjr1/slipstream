import type { Delivery, Encoder, TranscodeDecision } from "@slipstream/domain";
import { m } from "./runtime.ts";

/** Encoder names as their makers write them; not words to translate. */
const encoderNames: Readonly<Record<Encoder, string>> = {
  software: "x264",
  qsv: "Intel Quick Sync",
  vaapi: "VA-API",
  nvenc: "NVENC",
};

/**
 * How the server changes the stream on its way to the player: "Repackaged", "Sound converted",
 * "Converted". The player's details and its playback stats say it the same way.
 */
export const decisionText = (decision: Exclude<TranscodeDecision, "direct">): string =>
  decision === "remux"
    ? m.player_decision_remux()
    : decision === "audio"
      ? m.player_decision_audio()
      : m.player_decision_video();

/**
 * The playback stats' Delivery row (`deliveryOf` a session's plan): "Direct", or how the stream
 * is changed, with the encoder when the picture is converted ("Converted · NVENC").
 */
export const deliveryText = (delivery: Pick<Delivery, "decision" | "encoder">): string => {
  if (delivery.decision === "direct") return m.player_stats_direct();
  const how = decisionText(delivery.decision);
  return delivery.encoder === undefined ? how : `${how} · ${encoderNames[delivery.encoder]}`;
};

/** What converts a picture: "GPU (Intel Quick Sync)", the same in any language, or "processor". */
export const encoderText = (encoder: Encoder): string =>
  encoder === "software" ? m.now_processor() : `GPU (${encoderNames[encoder]})`;

/**
 * What the server converts for a player, for admins: "Picture converted · GPU (NVENC)". Sound is
 * always the processor's work, so only a converted picture says what converts it.
 */
export const conversionText = (conversion: {
  readonly soundConverted: boolean;
  readonly encoder?: Encoder;
}): string => {
  const { encoder, soundConverted } = conversion;
  if (encoder === undefined) {
    return soundConverted ? m.now_sound_converted() : m.now_not_converted();
  }
  const what = soundConverted ? m.now_both_converted() : m.now_picture_converted();
  return `${what} · ${encoderText(encoder)}`;
};
