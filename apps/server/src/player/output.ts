/**
 * What other players (TiviMate, VLC) read: an M3U playlist, the answers of an Xtream panel's
 * `player_api.php` and an XMLTV guide. Pure text and JSON; the routes are in `http/player.ts`.
 *
 * A channel's number comes from its name (FNV-1a), so it stays the same over restarts, and the
 * same as on proxies that number channels this way: a player's favourites survive a move here.
 */
import type { Programme } from "@slipstream/domain";
import { DateTime } from "effect";

/** A channel as a player sees it. */
export interface PlayerChannel {
  readonly channelId: string;
  readonly streamId: number;
  readonly name: string;
  readonly logoUrl: string | undefined;
  readonly group: string;
}

/** The player login a playlist is written for. */
export interface PlayerAccount {
  readonly username: string;
  readonly password: string;
  /** Streams at once; 0 for no limit. */
  readonly maxStreams: number;
  readonly watching: number;
}

/** The number of a channel or group name: 31 bits, never 0. */
export const playerNumber = (text: string): number => {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(text)) hash = Math.imul(hash ^ byte, 0x01000193);
  return hash & 0x7fffffff || 1;
};

/**
 * Each channel's number by its id. Of channels that share a name the one with the lowest id keeps
 * the name's number; the others' include their id.
 */
export const streamIds = (
  channels: ReadonlyArray<{ readonly id: string; readonly name: string }>,
): ReadonlyMap<string, number> => {
  const ids = new Map<string, number>();
  const taken = new Set<number>();
  for (const { id, name } of channels.toSorted((a, b) => (a.id < b.id ? -1 : 1))) {
    const own = playerNumber(name);
    const number = taken.has(own) ? playerNumber(`${name}#${id}`) : own;
    taken.add(number);
    ids.set(id, number);
  }
  return ids;
};

const streamUrl = (base: string, account: PlayerAccount, channel: PlayerChannel) =>
  `${base}/live/${account.username}/${account.password}/${channel.streamId}.ts`;

/** Text that stays inside a quoted M3U attribute and on its line. */
const m3uText = (text: string) => text.replaceAll(/[\r\n]+/gu, " ").replaceAll('"', "'");

/** The playlist; `base` is the address the player asked on. */
export const m3u = (
  base: string,
  account: PlayerAccount,
  channels: ReadonlyArray<PlayerChannel>,
): string =>
  [
    "#EXTM3U",
    ...channels.flatMap((channel) => {
      const name = m3uText(channel.name);
      return [
        `#EXTINF:-1 tvg-id="${channel.streamId}" tvg-name="${name}" tvg-logo="${m3uText(channel.logoUrl ?? "")}" group-title="${m3uText(channel.group)}",${name}`,
        streamUrl(base, account, channel),
      ];
    }),
    "",
  ].join("\n");

/** What `player_api.php` answers to `action`; the account for none and for any it doesn't know. */
export const xtream = (
  action: string,
  base: string,
  account: PlayerAccount,
  channels: ReadonlyArray<PlayerChannel>,
  now: Date,
): unknown => {
  switch (action) {
    case "get_live_categories":
      return [...new Set(channels.map((channel) => channel.group))].map((group) => ({
        category_id: String(playerNumber(group)),
        category_name: group,
        parent_id: 0,
      }));
    case "get_live_streams":
      return channels.map((channel, index) => ({
        num: index + 1,
        name: channel.name,
        stream_type: "live",
        stream_id: channel.streamId,
        stream_icon: channel.logoUrl ?? "",
        epg_channel_id: String(channel.streamId),
        tvg_id: String(channel.streamId),
        added: "0",
        category_id: String(playerNumber(channel.group)),
        custom_sid: "",
        tv_archive: 0,
        direct_source: streamUrl(base, account, channel),
        tv_archive_duration: 0,
      }));
    case "get_vod_categories":
    case "get_vod_streams":
    case "get_series_categories":
    case "get_series":
      return [];
    default: {
      const url = new URL(base);
      const secure = url.protocol === "https:";
      return {
        user_info: {
          username: account.username,
          password: account.password,
          message: "",
          auth: 1,
          status: "Active",
          exp_date: null,
          is_trial: "0",
          active_cons: String(account.watching),
          created_at: "0",
          max_connections: String(account.maxStreams),
          allowed_output_formats: ["ts"],
        },
        server_info: {
          url: url.hostname,
          port: url.port || (secure ? "443" : "80"),
          https_port: (secure && url.port) || "443",
          server_protocol: secure ? "https" : "http",
          rtmp_port: "1935",
          timezone: "UTC",
          timestamp_now: Math.floor(now.getTime() / 1000),
          time_now: now.toISOString().slice(0, 19).replace("T", " "),
        },
      };
    }
  }
};

const entities: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
};

/** Text safe in XML content and attributes; characters XML 1.0 cannot hold are dropped. */
const xml = (text: string) =>
  text
    .toWellFormed()
    // oxlint-disable-next-line no-control-regex -- these are the characters to drop
    .replaceAll(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/gu, "")
    .replaceAll(/[&<>"]/gu, (c) => entities[c] ?? c);

const element = (name: string, text: string | undefined) =>
  text === undefined ? "" : `<${name}>${xml(text)}</${name}>`;
const icon = (url: string | undefined) => (url === undefined ? "" : `<icon src="${xml(url)}"/>`);
const pad = (value: number) => String(value).padStart(2, "0");

/** A season or episode number as `xmltv_ns` counts, from 0; a special's season 0 has none. */
const index = (value = 0) => (value < 1 ? "" : value - 1);

/** `YYYYMMDDHHMMSS +0000`. */
const xmltvTime = (at: DateTime.Utc) =>
  `${DateTime.toDateUtc(at).toISOString().slice(0, 19).replaceAll(/[-:T]/gu, "")} +0000`;

/** The guide up to its first programme. */
export const xmltvHead = (channels: ReadonlyArray<PlayerChannel>): string =>
  [
    '<?xml version="1.0" encoding="UTF-8"?>\n<tv generator-info-name="Slipstream">\n',
    ...channels.map(
      (channel) =>
        `<channel id="${channel.streamId}">${element("display-name", channel.name)}${icon(channel.logoUrl)}</channel>\n`,
    ),
  ].join("");

/** One programme of the channel numbered `streamId`, its elements in the order the DTD asks. */
export const xmltvProgramme = (streamId: number, programme: Programme): string => {
  const { originalAirDate: date, episode } = programme;
  return [
    `<programme start="${xmltvTime(programme.start)}" stop="${xmltvTime(programme.end)}" channel="${streamId}">`,
    element("title", programme.title),
    element("sub-title", programme.subtitle),
    element("desc", programme.description),
    date === undefined
      ? ""
      : `<date>${date.year}${date.month === undefined ? "" : pad(date.month)}${date.month === undefined || date.day === undefined ? "" : pad(date.day)}</date>`,
    ...programme.categories.map((category) => element("category", category)),
    icon(programme.imageUrl ?? programme.onlineImageUrl),
    episode === undefined
      ? ""
      : `<episode-num system="xmltv_ns">${index(episode.season)}.${index(episode.episode)}.</episode-num>`,
    programme.repeat ? "<previously-shown/>" : "",
    programme.isNew === true ? "<new/>" : "",
    programme.live ? "<live/>" : "",
    "</programme>\n",
  ].join("");
};

/** What ends the guide. */
export const xmltvTail = "</tv>\n";
