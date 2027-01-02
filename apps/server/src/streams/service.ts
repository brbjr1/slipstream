/**
 * Streams (SPEC 7.9): each source's stream budget and who uses it right now, for the Server
 * strip, Settings › Sources and the player's "No free stream for watching" error, and stopping
 * someone's live stream to free one.
 *
 * One upstream stream is one channel capture: recordings and viewers of the same channel share
 * it. A stream with a recording on it counts as recording, every other one as watching.
 */
import { and, desc, eq, gt, gte, inArray, or, sql } from "drizzle-orm";
import { Clock, Context, Effect, Layer } from "effect";
import {
  type Conversions,
  Forbidden,
  type KeptReady,
  NotFound,
  type RecordingViewer,
  type SourceStreams,
  type StreamUse,
} from "@slipstream/api";
import {
  ChannelId,
  PlaybackSessionId,
  RecordingId,
  SourceId,
  type User,
  UserId,
} from "@slipstream/domain";
import { requireAdmin } from "../auth/service.ts";
import { Db } from "../db/client.ts";
import { toInstant } from "../db/codec.ts";
import { playbackSessions, playbackStates, recordings, sources, users } from "../db/schema.ts";
import { KeptShows } from "../kept/service.ts";
import { loadViewer, seesChannel } from "../household/viewer.ts";
import { type LiveSession, Playback } from "../playback/service.ts";
import { type UpstreamStream, Recorder } from "../recorder/engine.ts";
import { Shrinking } from "../recordings/convert.ts";
import { retainedStartSql } from "../recordings/store.ts";

/**
 * How long after a player last gave a sign it still counts as playing a recording. Players save
 * their position every `progressSaveIntervalMs`; the video itself is fetched without a word.
 */
export const PLAYING_MILLIS = 2 * 60_000;

/** A source row with what the overview needs. */
interface SourceRow {
  readonly id: string;
  readonly name: string;
  readonly maxStreams: number | null;
  readonly keptForRecordings: number | null;
}

/** When a running recording started using its stream: its padded start, or the capture start. */
interface RecordingStart {
  readonly channelId: string;
  readonly startMs: number;
}

/**
 * Builds the overview from sources, running captures and live sessions. `showUser` decides
 * whether a viewer's user id is shown (guests do not learn who else watches).
 */
export const streamOverview = (input: {
  readonly sources: ReadonlyArray<SourceRow>;
  readonly streams: ReadonlyArray<UpstreamStream>;
  readonly live: ReadonlyMap<string, LiveSession>;
  readonly recordings: ReadonlyMap<string, RecordingStart>;
  readonly showUser: (userId: string) => boolean;
  readonly showChannel: (channelId: string) => boolean;
}): Array<SourceStreams> =>
  input.sources.map((source) => {
    const onSource = input.streams.filter((stream) => stream.sourceId === source.id);
    const recording = onSource.filter((stream) =>
      stream.consumers.some((consumer) => consumer.kind === "recording"),
    ).length;
    const uses = onSource.flatMap((stream): Array<StreamUse> => {
      if (!input.showChannel(stream.channelId)) return [];
      const channelId = ChannelId.make(stream.channelId);
      return stream.consumers.flatMap((consumer): Array<StreamUse> => {
        if (consumer.kind === "recording") {
          const known = input.recordings.get(consumer.id);
          const since = Math.max(known?.startMs ?? stream.startedAtMs, stream.startedAtMs);
          return [
            {
              _tag: "Recording",
              channelId,
              recordingId: RecordingId.make(consumer.id),
              since: toInstant(since),
            },
          ];
        }
        const session = consumer.kind === "live" ? input.live.get(consumer.id) : undefined;
        if (session === undefined) return [];
        return [
          {
            _tag: "Watching",
            channelId,
            playbackSessionId: PlaybackSessionId.make(session.id),
            since: toInstant(session.createdAt),
            ...(input.showUser(session.userId) ? { userId: UserId.make(session.userId) } : {}),
            ...(session.deviceName === undefined ? {} : { deviceName: session.deviceName }),
            ...(session.kept === undefined
              ? {}
              : {
                  paused: {
                    ...(session.kept.title !== undefined && input.showUser(session.userId)
                      ? { title: session.kept.title }
                      : {}),
                    until: toInstant(session.kept.toMs),
                  },
                }),
          },
        ];
      });
    });
    return {
      sourceId: SourceId.make(source.id),
      name: source.name,
      counts: {
        ...(source.maxStreams === null ? {} : { maxStreams: source.maxStreams }),
        keptForRecordings: source.keptForRecordings ?? 0,
        recording,
        watching: onSource.length - recording,
      },
      uses,
    };
  });

const makeStreams = Effect.gen(function* () {
  const { read } = yield* Db;
  const recorder = yield* Recorder;
  const playback = yield* Playback;
  const keptShows = yield* KeptShows;
  const shrinking = yield* Shrinking;
  // A paused show that is kept holds its channel for someone, though nobody watches right now.
  const holding = Effect.zipWith(playback.liveSessions, keptShows.holders, (live, kept) => [
    ...live,
    ...kept,
  ]);

  const list = (actor: User) =>
    Effect.gen(function* () {
      const viewer = yield* loadViewer(read, actor);
      const sourceRows = yield* read
        .select({
          id: sources.id,
          name: sources.name,
          maxStreams: sources.maxStreams,
          keptForRecordings: sources.keptForRecordings,
        })
        .from(sources)
        .orderBy(sources.name)
        .pipe(Effect.orDie);
      const streams = yield* recorder.streams;
      const live = new Map((yield* holding).map((session) => [session.id, session]));
      const recordingIds = streams.flatMap((stream) =>
        stream.consumers.flatMap((consumer) =>
          consumer.kind === "recording" ? [consumer.id] : [],
        ),
      );
      const recordingRows =
        recordingIds.length === 0
          ? []
          : yield* read
              .select({
                id: recordings.id,
                channelId: recordings.channelId,
                startMs: retainedStartSql,
              })
              .from(recordings)
              .where(inArray(recordings.id, recordingIds))
              .pipe(Effect.orDie);
      return streamOverview({
        sources: sourceRows,
        streams,
        live,
        recordings: new Map(
          recordingRows.map((row) => [row.id, { channelId: row.channelId, startMs: row.startMs }]),
        ),
        showUser: (userId) => viewer.kind === "household" || userId === actor.id,
        showChannel: (channelId) => seesChannel(viewer, channelId),
      });
    });

  /**
   * Stops a live stream: your own, or as a household profile a household viewer's; admins stop
   * anyone's. Guests stop only their own. A stream held for a paused show lets the show go.
   */
  const stopWatching = (actor: User, sessionId: string) =>
    Effect.gen(function* () {
      const session = (yield* holding).find((candidate) => candidate.id === sessionId);
      if (session === undefined) {
        return yield* new NotFound({ entity: "playbackSession", id: sessionId });
      }
      if (session.userId !== actor.id && actor.role !== "admin") {
        const viewer = yield* loadViewer(read, actor);
        const [owner] = yield* read
          .select({ kind: users.kind })
          .from(users)
          .where(eq(users.id, session.userId))
          .pipe(Effect.orDie);
        if (viewer.kind !== "household" || owner?.kind !== "household") {
          return yield* new Forbidden();
        }
      }
      if (!(yield* playback.stopLive(sessionId))) yield* keptShows.stopHolder(sessionId);
      yield* Effect.logInfo("Stopped a live stream").pipe(
        Effect.annotateLogs({ sessionId, by: actor.id }),
      );
    });

  /**
   * Who is playing a recording, newest first, for admins: a stored session (so a restart forgets
   * nobody) that just started, or whose person's position in the recording was just saved.
   */
  const recordingViewers = (actor: User) =>
    Effect.gen(function* () {
      yield* requireAdmin(actor);
      const since = (yield* Clock.currentTimeMillis) - PLAYING_MILLIS;
      const rows = yield* read
        .select({
          id: playbackSessions.id,
          recordingId: recordings.id,
          title: recordings.title,
          userId: playbackSessions.userId,
          deviceName: playbackSessions.deviceName,
          createdAt: playbackSessions.createdAt,
        })
        .from(playbackSessions)
        .innerJoin(
          recordings,
          eq(recordings.id, sql`json_extract(${playbackSessions.request}, '$.source.recordingId')`),
        )
        .leftJoin(
          playbackStates,
          and(
            eq(playbackStates.userId, playbackSessions.userId),
            eq(playbackStates.targetKind, "Recording"),
            eq(playbackStates.targetId, recordings.id),
          ),
        )
        .where(
          or(
            gte(playbackSessions.createdAt, since),
            // A watched or unwatched mark writes the row too, always at position 0.
            and(gte(playbackStates.updatedAt, since), gt(playbackStates.positionMillis, 0)),
          ),
        )
        .orderBy(desc(playbackSessions.createdAt))
        .pipe(Effect.orDie);
      // A player that went away without a word leaves its session behind: the newest one counts.
      const seen = new Set<string>();
      return rows.flatMap((row): Array<RecordingViewer> => {
        const key = `${row.userId}/${row.recordingId}`;
        if (seen.has(key)) return [];
        seen.add(key);
        return [
          {
            playbackSessionId: PlaybackSessionId.make(row.id),
            recordingId: RecordingId.make(row.recordingId),
            title: row.title,
            userId: UserId.make(row.userId),
            ...(row.deviceName === null ? {} : { deviceName: row.deviceName }),
            since: toInstant(row.createdAt),
          },
        ];
      });
    });

  /** The channels that run on after their last viewer, for admins. */
  const keptReady = (actor: User) =>
    Effect.gen(function* () {
      yield* requireAdmin(actor);
      return (yield* recorder.streams).flatMap(({ channelId, keptReadyOn }): Array<KeptReady> =>
        keptReadyOn === undefined ? [] : [{ sourceId: keptReadyOn, channelId }],
      );
    });

  /** What is converted for each player, and in the background, for admins. */
  const conversions = (actor: User) =>
    Effect.gen(function* () {
      yield* requireAdmin(actor);
      const sent = yield* playback.lastSent;
      return {
        streams: sent.map(({ id, ...converted }) => ({
          playbackSessionId: PlaybackSessionId.make(id),
          ...converted,
        })),
        ...(shrinking.now === undefined ? {} : { shrinking: shrinking.now }),
      } satisfies Conversions;
    });

  return { conversions, keptReady, list, recordingViewers, stopWatching };
});

/** The stream budget overview. */
export class Streams extends Context.Service<Streams, Effect.Success<typeof makeStreams>>()(
  "@slipstream/server/Streams",
) {
  static readonly layer = Layer.effect(Streams, makeStreams);
}
