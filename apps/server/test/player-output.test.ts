/** What other players read: channel numbers, the playlist, Xtream answers and the guide. */
import { assert, describe, expect, it, test } from "@effect/vitest";
import { ChannelId, type Programme, ProgrammeId } from "@slipstream/domain";
import { collectXmltv, parseXmltvStream } from "@slipstream/sources";
import { DateTime, Effect, Stream } from "effect";
import {
  m3u,
  type PlayerAccount,
  type PlayerChannel,
  playerNumber,
  streamIds,
  xmltvHead,
  xmltvProgramme,
  xmltvTail,
  xtream,
} from "../src/player/output.ts";

const account: PlayerAccount = { username: "ann", password: "secret", maxStreams: 2, watching: 0 };
const espn: PlayerChannel = {
  channelId: "c1",
  streamId: 7,
  name: "ESPN",
  logoUrl: "http://l/e.png",
  group: "Sports",
};
const now = new Date("2027-01-01T18:05:09Z");

/** Numbers as KPTV Proxy and Xtream panels like it give them: FNV-1a of the name. */
const KNOWN = [
  ["ESPNHD", 1251199987],
  ["11.1 KHOU-HD", 1911794148],
  ["2.1 KPRC-HD", 853386827],
  ["20.1 KTXH DT", 2024707823],
  ["26.1 KRIV DT", 446490058],
] as const;

describe("channel numbers", () => {
  test("come from the name, as other proxies number channels", () => {
    for (const [name, id] of KNOWN) expect(playerNumber(name)).toBe(id);
  });

  test("two channels of one name get their own, whatever the order", () => {
    const a = { id: "a", name: "ESPN" };
    const b = { id: "b", name: "ESPN" };
    const ids = streamIds([b, a]);
    expect(ids.get("a")).toBe(playerNumber("ESPN"));
    expect(ids.get("b")).toBe(playerNumber("ESPN#b"));
    expect(streamIds([a, b])).toEqual(ids);
  });
});

describe("the playlist", () => {
  test("lists each channel with its stream", () => {
    expect(m3u("https://tv.example", account, [espn])).toBe(
      `#EXTM3U\n#EXTINF:-1 tvg-id="7" tvg-name="ESPN" tvg-logo="http://l/e.png" group-title="Sports",ESPN\nhttps://tv.example/live/ann/secret/7.ts\n`,
    );
  });

  test("a name can't break it", () => {
    const text = m3u("https://tv.example", account, [{ ...espn, name: 'A "B"\r\nC, D' }]);
    expect(text).toContain(`tvg-name="A 'B' C, D"`);
    expect(text.split("\n")).toHaveLength(4);
  });
});

const ask = (action: string, base = "https://tv.example") =>
  xtream(action, base, account, [espn], now);

describe("Xtream answers", () => {
  test("describe the account and the server", () => {
    expect(ask("")).toMatchObject({
      user_info: {
        username: "ann",
        password: "secret",
        message: "",
        auth: 1,
        status: "Active",
        exp_date: null,
        is_trial: "0",
        active_cons: "0",
        created_at: "0",
        max_connections: "2",
        allowed_output_formats: ["ts"],
      },
      server_info: {
        url: "tv.example",
        port: "443",
        https_port: "443",
        server_protocol: "https",
        rtmp_port: "1935",
        timezone: "UTC",
        timestamp_now: now.getTime() / 1000,
        time_now: "2027-01-01 18:05:09",
      },
    });
    expect(ask("", "http://192.168.1.2:8108")).toMatchObject({
      server_info: { url: "192.168.1.2", port: "8108", server_protocol: "http" },
    });
  });

  test("list groups and channels", () => {
    const category = String(playerNumber("Sports"));
    expect(ask("get_live_categories")).toEqual([
      { category_id: category, category_name: "Sports", parent_id: 0 },
    ]);
    expect(ask("get_live_streams")).toEqual([
      {
        num: 1,
        name: "ESPN",
        stream_type: "live",
        stream_id: 7,
        stream_icon: "http://l/e.png",
        epg_channel_id: "7",
        tvg_id: "7",
        added: "0",
        category_id: category,
        custom_sid: "",
        tv_archive: 0,
        direct_source: "https://tv.example/live/ann/secret/7.ts",
        tv_archive_duration: 0,
      },
    ]);
  });

  test("have no films or series, and answer anything unknown with the account", () => {
    for (const none of [
      "get_vod_categories",
      "get_vod_streams",
      "get_series_categories",
      "get_series",
    ]) {
      expect(ask(none)).toEqual([]);
    }
    expect(ask("get_short_epg")).toMatchObject({ user_info: { auth: 1 } });
  });
});

describe("the guide", () => {
  const programme: Programme = {
    id: ProgrammeId.make("p1"),
    channelId: ChannelId.make("c1"),
    start: DateTime.makeUnsafe("2027-01-01T20:00:00Z"),
    end: DateTime.makeUnsafe("2027-01-01T20:30:00Z"),
    title: `Tom & "Jerry" <1>`,
    subtitle: "A & B",
    description: "Line\u0007 one",
    categories: ["Kids & Co", "Comedy"],
    episode: { season: 3, episode: 12 },
    originalAirDate: { year: 2026, month: 2, day: 5 },
    repeat: false,
    live: true,
    isNew: true,
    imageUrl: "http://l/p.png?a=1&b=2",
  };

  it.effect("parses back to what went in", () =>
    Effect.gen(function* () {
      const text =
        xmltvHead([{ ...espn, name: "A & <B>" }]) + xmltvProgramme(7, programme) + xmltvTail;
      const guide = yield* collectXmltv(parseXmltvStream(Stream.make(text)));
      assert.deepStrictEqual(guide.issues, []);
      expect(guide.channels).toMatchObject([
        { id: "7", displayNames: ["A & <B>"], icon: "http://l/e.png" },
      ]);
      expect(guide.programmes).toMatchObject([
        {
          channel: "7",
          start: DateTime.toEpochMillis(programme.start),
          stop: DateTime.toEpochMillis(programme.end),
          title: programme.title,
          subTitle: "A & B",
          description: "Line one",
          date: "20260205",
          categories: ["Kids & Co", "Comedy"],
          icon: "http://l/p.png?a=1&b=2",
          episode: { season: 3, episode: 12 },
          isNew: true,
          live: true,
          previouslyShown: false,
        },
      ]);
    }),
  );

  it.effect("leaves out what is not known, and marks a repeat", () =>
    Effect.gen(function* () {
      const plain: Programme = {
        id: programme.id,
        channelId: programme.channelId,
        start: programme.start,
        end: programme.end,
        title: "News",
        categories: [],
        episode: { episode: 4 },
        repeat: true,
        live: false,
      };
      const text =
        xmltvHead([{ ...espn, logoUrl: undefined }]) + xmltvProgramme(7, plain) + xmltvTail;
      const guide = yield* collectXmltv(parseXmltvStream(Stream.make(text)));
      expect(guide.channels[0]?.icon).toBeUndefined();
      expect(guide.programmes[0]).toMatchObject({ previouslyShown: true, isNew: false });
      expect(guide.programmes[0]?.episode).toMatchObject({ season: undefined, episode: 4 });
      expect(text).not.toContain("undefined");
      // A special's season 0 has no number in xmltv_ns, which counts from 0.
      const special = xmltvProgramme(7, { ...plain, episode: { season: 0, episode: 5 } });
      expect(special).toContain('<episode-num system="xmltv_ns">.4.</episode-num>');
    }),
  );
});
