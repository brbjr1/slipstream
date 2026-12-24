/**
 * What an HDHomeRun tuner says about itself, as a playlist and guide: its channels
 * (`/lineup.json`), its key for the guide service (`/discover.json`), and that guide with each
 * channel under its number on the device.
 */
import { Schema } from "effect";
import type { M3uPlaylist } from "./m3u.ts";
import type { XmltvChannel, XmltvProgramme } from "./xmltv.ts";

/** `/discover.json`, as far as it is read. */
export const DeviceInfo = Schema.Struct({ DeviceAuth: Schema.NonEmptyString });

/** `/lineup.json`: the channels the device found. */
export const Lineup = Schema.Array(
  Schema.Struct({
    GuideNumber: Schema.String,
    GuideName: Schema.String,
    URL: Schema.String,
    /** 1 for copy-protected channels, which only HDHomeRun's own apps can play. */
    DRM: Schema.optionalKey(Schema.Number),
    Favorite: Schema.optionalKey(Schema.Number),
  }),
);
type Lineup = typeof Lineup.Type;

/**
 * A channel's guide id: its number on the device. The guide's own ids are not used, so a channel
 * stays the same one when the guide leaves it out for a day.
 */
const guideId = (number: string): string => `hdhomerun:${number}`;

/** The device's number for each guide channel; the guide lists it among the display names. */
const numbersByChannel = (
  lineup: Lineup,
  channels: ReadonlyArray<XmltvChannel>,
): Map<string, string> => {
  const free = new Set(lineup.map((entry) => entry.GuideNumber));
  const numbers = new Map<string, string>();
  for (const channel of channels) {
    const number = channel.displayNames.find((name) => free.has(name));
    if (number === undefined) continue;
    free.delete(number);
    numbers.set(channel.id, number);
  }
  return numbers;
};

/** The channels Slipstream can play, named like the device's own playlist ("11.1 KHOU-HD"). */
export const devicePlaylist = (
  lineup: Lineup,
  channels: ReadonlyArray<XmltvChannel>,
): M3uPlaylist => {
  const numbers = numbersByChannel(lineup, channels);
  const logos = new Map(channels.map((channel) => [numbers.get(channel.id), channel.icon]));
  return {
    guideUrls: [],
    attributes: {},
    issues: [],
    entries: lineup
      .filter((entry) => entry.DRM !== 1)
      .map((entry, index) => ({
        name: `${entry.GuideNumber} ${entry.GuideName}`,
        url: entry.URL,
        duration: -1,
        tvgId: guideId(entry.GuideNumber),
        tvgLogo: logos.get(entry.GuideNumber),
        groupTitle: entry.Favorite === 1 ? "Favorites" : undefined,
        channelNumber: entry.GuideNumber,
        attributes: {},
        line: index + 1,
      })),
  };
};

/** The guide of the device's channels, under the ids `devicePlaylist` gives them. */
export const deviceGuide = (
  lineup: Lineup,
  guide: {
    readonly channels: ReadonlyArray<XmltvChannel>;
    readonly programmes: ReadonlyArray<XmltvProgramme>;
  },
) => {
  const numbers = numbersByChannel(lineup, guide.channels);
  return {
    channels: guide.channels.flatMap((channel) => {
      const number = numbers.get(channel.id);
      return number === undefined ? [] : [{ ...channel, id: guideId(number) }];
    }),
    programmes: guide.programmes.flatMap((programme) => {
      const number = numbers.get(programme.channel);
      return number === undefined ? [] : [{ ...programme, channel: guideId(number) }];
    }),
  };
};
