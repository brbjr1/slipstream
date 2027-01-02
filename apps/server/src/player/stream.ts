/**
 * Live TV as one endless MPEG-TS stream, for players that know nothing of Slipstream. It is a
 * playback session like any other (limits, access, shared captures and conversions): the channel's
 * segments go one after the other through an ffmpeg that only repackages them, so timestamps run
 * on over segment ends and reconnects. Session and ffmpeg last as long as the request.
 */
import { createReadStream } from "node:fs";
import { and, desc, eq, isNull } from "drizzle-orm";
import { Clock, Effect, Schedule, Schema, type Scope, Stream } from "effect";
import type { Forbidden, NotFound, StreamLimitReached } from "@slipstream/api";
import { ChannelId, type MediaCapabilities } from "@slipstream/domain";
import { type Segment, spawnScoped } from "@slipstream/recorder";
import type { RequestOrigin } from "../auth/service.ts";
import { channelSegments } from "../captures/segments.ts";
import { ServerConfig } from "../config.ts";
import { Db } from "../db/client.ts";
import { captures } from "../db/schema.ts";
import { EventBus } from "../events.ts";
import { Hls } from "../hls/service.ts";
import { convertSegment } from "../http/hls.ts";
import { Playback } from "../playback/service.ts";
import { atLiveEdge, liveStream, sessionStream, Transcoder } from "../transcode/service.ts";
import { variantName } from "../transcode/variant.ts";
import type { SignedPlayer } from "./service.ts";

/** What TV boxes and players have played for years; the rest is converted. */
export const PLAYER_CAPABILITIES: MediaCapabilities = {
  video: ["h264", "hevc"].map((codec) => ({
    codec,
    profiles: [],
    maxWidth: 3840,
    maxHeight: 2160,
  })),
  audio: ["aac", "mp3", "mp2", "ac3", "eac3"],
  audioPassthrough: [],
  hdr: false,
  canDeinterlace: true,
  audioTrackSelection: true,
};

/** Segments in, one stream out: copied, with timestamps that run on where the input's jump. */
export const joinArgs: ReadonlyArray<string> =
  "-v error -fflags +genpts -analyzeduration 1000000 -f mpegts -i pipe:0 -map 0:v:0? -map 0:a? -c copy -flush_packets 1 -f mpegts pipe:1".split(
    " ",
  );

/** How much a player gets at once, so it starts right away. */
const START_BACK_MILLIS = 6000;
/** How long a player waits for its first segment. */
const FIRST_SEGMENT_WAIT = "20 seconds";
/** How often a stream checks that it may go on. */
const CHECK_EVERY = "10 seconds";
/** A stream ends when nothing moved for this long: no new segment, or nobody reading. */
const STUCK_MILLIS = 30_000;

/** The channel has nothing to send (yet). */
export class NoPicture extends Schema.TaggedError<NoPicture>()("NoPicture", {}) {}

/**
 * What of a channel's segments (in time order) a player gets after `last`. `ended`: the channel
 * goes on in another capture, maybe of another source in another format, which one stream can't.
 */
export const nextSegments = (
  list: ReadonlyArray<Segment>,
  last: Segment | undefined,
): { readonly send: ReadonlyArray<Segment>; readonly ended: boolean } => {
  if (last === undefined) {
    const newest = list.at(-1);
    if (newest === undefined) return { send: [], ended: false };
    const from = newest.startMs + newest.durationMs - START_BACK_MILLIS;
    return {
      send: list.filter(
        (segment) =>
          segment.captureId === newest.captureId && segment.startMs + segment.durationMs > from,
      ),
      ended: false,
    };
  }
  const send = list.filter(
    (segment) => segment.captureId === last.captureId && segment.sequence > last.sequence,
  );
  const moved = list.some(
    (segment) => segment.captureId !== last.captureId && segment.startMs > last.startMs,
  );
  return { send, ended: send.length === 0 && moved };
};

/**
 * `channelId` live for `player`, held until the scope closes. The stream is for the calling fiber
 * to send: it is interrupted when the player may not go on, or stopped reading.
 */
export const playerStream = (
  player: SignedPlayer,
  channelId: string,
  origin: RequestOrigin,
): Effect.Effect<
  Stream.Stream<Uint8Array>,
  StreamLimitReached | NotFound | Forbidden | NoPicture,
  Scope.Scope | Playback | Hls | Transcoder | EventBus | Db | ServerConfig
> =>
  Effect.gen(function* () {
    const { read } = yield* Db;
    const playback = yield* Playback;
    const hls = yield* Hls;
    const services = yield* Effect.context<Hls | Transcoder>();
    const { ffmpegPath } = yield* ServerConfig;
    const nextSegment = yield* (yield* EventBus).nextSegment(channelId);
    const client = { sessionId: player.sessionId, deviceName: player.username, origin };

    /** The segments after `last`, waiting for them; none once the channel moved on. */
    const after = (last: Segment) =>
      Effect.gen(function* () {
        for (;;) {
          const list = yield* channelSegments(
            read,
            channelId,
            last.startMs,
            Number.MAX_SAFE_INTEGER,
          );
          const { send, ended } = nextSegments(list, last);
          if (ended || send.length > 0) return send;
          yield* nextSegment;
        }
      });

    /** Where to start, in the capture that runs now: an older one's end would soon be over. */
    const beginning = Effect.gen(function* () {
      for (;;) {
        const [running] = yield* read
          .select({ id: captures.id, startedAt: captures.startedAt })
          .from(captures)
          .where(and(eq(captures.channelId, channelId), isNull(captures.endedAt)))
          .orderBy(desc(captures.startedAt))
          .limit(1)
          .pipe(Effect.orDie);
        if (running !== undefined) {
          const from = Math.max(
            running.startedAt,
            (yield* Clock.currentTimeMillis) - 2 * STUCK_MILLIS,
          );
          const list = yield* channelSegments(read, channelId, from, Number.MAX_SAFE_INTEGER);
          const { send } = nextSegments(
            list.filter((segment) => segment.captureId === running.id),
            undefined,
          );
          if (send.length > 0) return send;
        }
        yield* nextSegment;
      }
    });

    const { session, first } = yield* Effect.gen(function* () {
      const held = yield* Effect.acquireRelease(
        playback
          .createSession(
            player.user,
            {
              source: { _tag: "Live", channelId: ChannelId.make(channelId) },
              capabilities: PLAYER_CAPABILITIES,
              quality: { _tag: "Original" },
            },
            client,
          )
          .pipe(
            // Changing channels: players ask for the next stream before the last one is gone.
            Effect.retry({
              while: (error) => error._tag === "StreamLimitReached",
              schedule: Schedule.spaced("250 millis"),
              times: 8,
            }),
          ),
        ({ id }) => Effect.ignore(playback.endSession(player.user, id)),
        { interruptible: true },
      );
      return { session: held, first: yield* beginning };
    }).pipe(
      Effect.timeoutOrElse({
        duration: FIRST_SEGMENT_WAIT,
        orElse: () => Effect.fail(new NoPicture()),
      }),
    );
    // Decided again now that the capture runs: until then an older one's format may have counted.
    const { rungs } = yield* playback.updateSession(player.user, session.id, {}, client);
    const plan = rungs?.[0]?.plan;
    if (plan === undefined) return yield* new NoPicture();
    const name = variantName(plan);

    /** The file with a segment as this player gets it. */
    const fileOf = (segment: Segment) =>
      Effect.gen(function* () {
        const stored = yield* hls.segmentFile(segment.captureId, segment.sequence);
        if (stored === undefined || name === undefined) return stored;
        const live = atLiveEdge(segment, yield* Clock.currentTimeMillis);
        const file = yield* convertSegment({ name, variant: plan }, segment, stored, {
          holder: session.id,
          stream: live ? liveStream(channelId) : sessionStream(session.id),
          liveEdgeOf: live ? channelId : undefined,
        });
        return file === undefined ? undefined : { file, slice: undefined };
      }).pipe(Effect.provideContext(services));

    let movedAt = yield* Clock.currentTimeMillis;
    const bytesOf = (segment: Segment) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const found = yield* fileOf(segment);
          // Left out, or stored where the rest is converted, the picture would break.
          if (found === undefined) return yield* new NoPicture();
          yield* playback.sent(session.id, player.user.id, plan);
          const { file, slice } = found;
          return Stream.fromAsyncIterable<Uint8Array, NoPicture>(
            createReadStream(
              file,
              slice && { start: slice.offset, end: slice.offset + slice.bytes - 1 },
            ),
            () => new NoPicture(),
          );
        }),
      );
    const input = Stream.unfold(undefined as Segment | undefined, (last) =>
      Effect.map(last === undefined ? Effect.succeed(first) : after(last), (send) => {
        const newest = send.at(-1);
        return newest === undefined ? undefined : ([send, newest] as const);
      }),
    ).pipe(
      Stream.flatMap(Stream.fromIterable),
      Stream.flatMap(bytesOf),
      Stream.tap(() =>
        Effect.map(Clock.currentTimeMillis, (now) => {
          movedAt = now;
        }),
      ),
      Stream.catch(() => Stream.empty),
    );
    // Asked to stop, ffmpeg would wait to write what nobody reads any more, and hold the session
    // (one of the profile's streams) until it is killed anyway.
    const ffmpeg = yield* Effect.orDie(
      spawnScoped(ffmpegPath, joinArgs, { stdin: input, killSignal: "SIGKILL" }),
    );
    yield* ffmpeg.stderr.pipe(
      Stream.runForEach((line) => Effect.logDebug(`Joining segments: ${line}`)),
      Effect.forkScoped,
    );

    const mayGoOn = Effect.gen(function* () {
      if ((yield* Clock.currentTimeMillis) - movedAt > STUCK_MILLIS) return false;
      yield* playback.touch(session.id, player.user.id);
      // Gone when it was stopped in Settings.
      const open = (yield* playback.liveSessions).some(({ id }) => id === session.id);
      const grant = { sid: player.sessionId, u: player.user.id };
      return open && (yield* playback.admits(grant, { _tag: "Channel", channelId }));
    });
    // Its own fiber interrupts the sending one: a player that reads nothing holds that one up.
    yield* Effect.withFiber((sending) =>
      mayGoOn.pipe(
        Effect.delay(CHECK_EVERY),
        Effect.repeat({ while: (goesOn) => goesOn }),
        // A check that failed ends the stream too: it would go on unchecked.
        Effect.exit,
        Effect.andThen(Effect.sync(() => sending.interruptUnsafe())),
        Effect.forkScoped,
      ),
    );
    return ffmpeg.stdoutBytes;
  }).pipe(
    // For ranges of the past only.
    Effect.catchTags({ InvalidInput: Effect.die, RangeNotCaptured: Effect.die }),
  );
