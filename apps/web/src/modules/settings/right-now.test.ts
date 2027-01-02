import { DateTime } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import type { SourceStreams, StreamUse } from "@slipstream/api";
import {
  type Capture,
  CaptureId,
  type Channel,
  ChannelId,
  PlaybackSessionId,
  RecordingId,
  SourceId,
  SourceStreamId,
  UserId,
} from "@slipstream/domain";
import { setTimeZone } from "@slipstream/i18n";
import { sinceLine, sourceBlocks } from "./right-now.ts";

const at = (minutes: number) => DateTime.makeUnsafe(minutes * 60_000);
const channel = (id: string, name: string): Channel => ({
  id: ChannelId.make(id),
  name,
  favourite: false,
  hidden: false,
});
const watching = (channelId: string, user: string, device?: string): StreamUse => ({
  _tag: "Watching",
  channelId: ChannelId.make(channelId),
  playbackSessionId: PlaybackSessionId.make(`${user}-${channelId}`),
  since: at(5),
  userId: UserId.make(user),
  ...(device === undefined ? {} : { deviceName: device }),
});
const recording = (channelId: string, id: string): StreamUse => ({
  _tag: "Recording",
  channelId: ChannelId.make(channelId),
  recordingId: RecordingId.make(id),
  since: at(3),
});
const capture = (channelId: string, started: number, bitrateKbps: number): Capture => ({
  id: CaptureId.make(`${channelId}-${started}`),
  channelId: ChannelId.make(channelId),
  sourceStreamId: SourceStreamId.make("stream"),
  startedAt: at(started),
  state: "running",
  stats: { bytes: 1, segments: 1, reconnects: started, bitrateKbps },
});
const source = (uses: StreamUse[], used: number, maxStreams?: number): SourceStreams => ({
  sourceId: SourceId.make("sat"),
  name: "Sat",
  counts: {
    ...(maxStreams === undefined ? {} : { maxStreams }),
    keptForRecordings: 0,
    recording: 0,
    watching: used,
  },
  uses,
});
const blockOf = (
  streams: SourceStreams,
  captures: Capture[] = [],
  keptReady: { sourceId: SourceId; channelId: ChannelId }[] = [],
) => {
  const [block] = sourceBlocks({
    streams: [streams],
    captures,
    keptReady,
    channels: [channel("sport", "Sport"), channel("arte", "Arte")],
    profiles: [{ id: UserId.make("kim"), displayName: "Kim" }],
    recordings: [{ id: RecordingId.make("race"), title: "Big race" }],
  });
  if (block === undefined) throw new Error("no block");
  return block;
};

const kept = (sourceId: string, channelId: string) => ({
  sourceId: SourceId.make(sourceId),
  channelId: ChannelId.make(channelId),
});

describe("the streams in use", () => {
  it("gives two viewers of a channel one row, and sorts rows by channel", () => {
    const block = blockOf(
      source(
        [watching("sport", "kim", "Shield"), watching("arte", "kim"), watching("sport", "gus")],
        2,
        5,
      ),
    );
    expect(block).toMatchObject({ name: "Sat", used: 2, max: 5, starting: 0 });
    expect(block.rows.map((row) => row.channel)).toEqual(["Arte", "Sport"]);
    expect(block.rows[1]?.viewers).toEqual([
      { sessionId: "kim-sport", name: "Kim", device: "Shield", since: at(5) },
      // Gus's profile is gone.
      { sessionId: "gus-sport", name: undefined, device: undefined, since: at(5) },
    ]);
  });

  it("gives a viewer and a recording of a channel one row", () => {
    const block = blockOf(source([recording("sport", "race"), watching("sport", "kim")], 1));
    expect(block.rows).toHaveLength(1);
    expect(block.rows[0]?.recordings).toEqual([{ id: "race", title: "Big race", since: at(3) }]);
    expect(block.rows[0]?.viewers).toHaveLength(1);
  });

  it("has a row without people for a channel kept ready, which counts as no use", () => {
    const block = blockOf(
      source([watching("sport", "kim")], 1),
      [capture("arte", 1, 10)],
      // Sport was read a moment before Kim came back to it.
      [kept("sat", "arte"), kept("sat", "sport"), kept("cable", "sport")],
    );
    expect(block).toMatchObject({ used: 1, starting: 0 });
    expect(block.rows).toHaveLength(2);
    expect(block.rows[0]).toMatchObject({
      channel: "Arte",
      viewers: [],
      recordings: [],
      bitrateKbps: 10,
    });
    expect(block.rows[1]?.viewers).toHaveLength(1);
  });

  it("counts the streams that start for someone not named yet", () => {
    expect(blockOf(source([watching("sport", "kim")], 3)).starting).toBe(2);
    expect(blockOf(source([watching("sport", "kim")], 0)).starting).toBe(0);
  });

  it("takes the newest capture's numbers, and none without one", () => {
    const uses = [watching("sport", "kim"), watching("arte", "kim")];
    const captures = [capture("sport", 1, 10), capture("sport", 4, 40), capture("sport", 2, 20)];
    const [arte, sport] = blockOf(source(uses, 2), captures).rows;
    expect(sport).toMatchObject({ bitrateKbps: 40, reconnects: 4 });
    expect(arte).toMatchObject({ bitrateKbps: undefined, reconnects: undefined });
  });

  it("leaves out the name of a deleted channel or recording", () => {
    const [row] = blockOf(source([recording("gone", "deleted")], 1)).rows;
    expect(row).toMatchObject({ channel: undefined, recordings: [{ title: undefined }] });
  });

  it("has no limit for a source without one, and no rows when nothing runs", () => {
    expect(blockOf(source([], 0))).toMatchObject({ max: undefined, used: 0, rows: [] });
  });
});

describe("since when", () => {
  afterEach(() => setTimeZone(undefined));

  it("adds the day only when it is another one on the household's clock", () => {
    setTimeZone("Europe/Berlin");
    const now = Date.parse("2027-01-02T00:15:00Z");
    // 00:55 in Berlin, still the day before in UTC.
    expect(sinceLine(DateTime.makeUnsafe("2027-01-01T23:55:00Z"), now)).not.toContain("Sat");
    expect(sinceLine(DateTime.makeUnsafe("2027-01-01T22:55:00Z"), now)).toContain("Fri");
  });
});
