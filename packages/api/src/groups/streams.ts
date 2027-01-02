import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api";
import {
  ChannelId,
  Encoder,
  Instant,
  PlaybackSessionId,
  RecordingId,
  SourceId,
  StreamCounts,
  UserId,
} from "@slipstream/domain";
import { Forbidden, NotFound } from "../errors.ts";
import { Authentication } from "../security.ts";

/** One upstream stream in use: by a recording, or by someone watching live. */
export const StreamUse = Schema.TaggedUnion({
  Recording: { channelId: ChannelId, recordingId: RecordingId, since: Instant },
  Watching: {
    channelId: ChannelId,
    /**
     * The playback session to stop ("Stop arte on Kitchen Shield"), or what stands for a paused
     * show whose channel keeps running (`LiveKeep.keepPausedDays`): stopping it lets the show go.
     */
    playbackSessionId: PlaybackSessionId,
    since: Instant,
    /** Absent for other people when the caller is a guest. */
    userId: Schema.optionalKey(UserId),
    /** "Kitchen Shield", "Pixel 9"; absent for browsers without a device name. */
    deviceName: Schema.optionalKey(Schema.String),
    /**
     * Nobody watches: this is a paused show, whose channel runs `until` it has ended. The title
     * is absent without one in the guide, and like `userId`.
     */
    paused: Schema.optionalKey(
      Schema.Struct({ title: Schema.optionalKey(Schema.String), until: Instant }),
    ),
  },
}).annotate({ identifier: "StreamUse" });
export type StreamUse = typeof StreamUse.Type;

/**
 * One source's stream budget: "tvproxy allows 4 streams: 2 are kept for recordings, 2 for
 * watching" (SPEC 7.9). `streamHeadroom` in the domain turns the counts into free streams and
 * the at-limit state, the same way the server decides.
 */
export const SourceStreams = Schema.Struct({
  sourceId: SourceId,
  name: Schema.NonEmptyString,
  counts: StreamCounts,
  uses: Schema.Array(StreamUse),
}).annotate({ identifier: "SourceStreams" });
export type SourceStreams = typeof SourceStreams.Type;

/** Someone playing a recording right now, which uses no upstream stream. */
export const RecordingViewer = Schema.Struct({
  playbackSessionId: PlaybackSessionId,
  recordingId: RecordingId,
  title: Schema.String,
  userId: UserId,
  /** Absent for browsers, as in `StreamUse`. */
  deviceName: Schema.optionalKey(Schema.String),
  since: Instant,
}).annotate({ identifier: "RecordingViewer" });
export type RecordingViewer = typeof RecordingViewer.Type;

/**
 * A channel that runs on after its last viewer (Settings › Recording › Live TV). Its stream is
 * anyone's who needs one, so `SourceStreams` counts it nowhere.
 */
export const KeptReady = Schema.Struct({
  sourceId: SourceId,
  channelId: ChannelId,
}).annotate({ identifier: "KeptReady" });
export type KeptReady = typeof KeptReady.Type;

/** What the server converted in the last segment it sent a playback session. */
export const StreamConversion = Schema.Struct({
  playbackSessionId: PlaybackSessionId,
  soundConverted: Schema.Boolean,
  /** What converted the picture; absent when it went out as it came. */
  encoder: Schema.optionalKey(Encoder),
}).annotate({ identifier: "StreamConversion" });
export type StreamConversion = typeof StreamConversion.Type;

/** What the server converts right now. It keeps this in memory only. */
export const Conversions = Schema.Struct({
  /** Sessions nothing was sent to yet, or not since the server started, are left out. */
  streams: Schema.Array(StreamConversion),
  /** The recording being converted to a smaller file, if one is. */
  shrinking: Schema.optionalKey(Schema.Struct({ recordingId: RecordingId, encoder: Encoder })),
}).annotate({ identifier: "Conversions" });
export type Conversions = typeof Conversions.Type;

/**
 * Streams: what the Server strip ("4 of 4 streams · 2 recording, 2 watching · 2 kept for
 * recordings"), Settings › Sources and the player's "No free stream for watching" error read.
 * Every signed-in profile may list them (the error names who watches); guests see other
 * people's uses without `userId`. Household profiles may stop any household viewer's stream,
 * guests only their own (`Forbidden`). Refetch on `ServerEvent.CaptureChanged`.
 * `recordingViewers`, `keptReady` and `conversions` are for admins; nothing announces a change
 * of them.
 */
export class StreamsGroup extends HttpApiGroup.make("streams")
  .add(
    HttpApiEndpoint.get("list", "/", { success: Schema.Array(SourceStreams) }),
    HttpApiEndpoint.get("recordingViewers", "/recordings", {
      success: Schema.Array(RecordingViewer),
      error: Forbidden,
    }),
    HttpApiEndpoint.get("keptReady", "/kept-ready", {
      success: Schema.Array(KeptReady),
      error: Forbidden,
    }),
    HttpApiEndpoint.get("conversions", "/conversions", {
      success: Conversions,
      error: Forbidden,
    }),
    HttpApiEndpoint.post("stopWatching", "/watching/:playbackSessionId/stop", {
      params: { playbackSessionId: PlaybackSessionId },
      success: HttpApiSchema.NoContent,
      error: [NotFound, Forbidden],
    }),
  )
  .middleware(Authentication)
  .prefix("/streams")
  .annotateMerge(OpenApi.annotations({ title: "Streams" })) {}
