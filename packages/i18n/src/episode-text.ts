import type { ProgrammeInfo } from "@slipstream/domain";
import { formatters, m } from "./runtime.ts";

/** Which episode a programme is and when it first aired: "S1 E8 · First aired Feb 4, 2010". */
export const episodeFacts = (
  programme: Pick<ProgrammeInfo, "episode" | "originalAirDate">,
): string => {
  const { episode, originalAirDate: aired } = programme;
  const code = [
    episode?.season === undefined ? undefined : `S${episode.season}`,
    episode?.episode === undefined ? undefined : `E${episode.episode}`,
  ].filter((part) => part !== undefined);
  const date =
    aired === undefined
      ? undefined
      : aired.month === undefined || aired.day === undefined
        ? String(aired.year)
        : formatters().date(new Date(aired.year, aired.month - 1, aired.day, 12));
  return [
    ...(code.length === 0 ? [] : [code.join(" ")]),
    ...(date === undefined ? [] : [m.guide_first_aired({ date })]),
  ].join(" · ");
};
