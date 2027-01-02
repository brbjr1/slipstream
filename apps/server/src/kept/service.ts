/**
 * Kept shows (Settings › Recording › Live TV › "Keep a paused show"): someone pauses live TV for
 * so long that their place leaves the rewind window, and finishes the show later. The player
 * reports the pause; the show at that spot then stays in the live cache (`KeptStretches`) and
 * its channel keeps running until the show has ended, whoever watches. It is no recording: it
 * is the profile's own, and goes when there is nothing left to come back to (it was watched, or
 * its profile watches the channel live again), when it is removed or when its days are over.
 */
import { asc, eq, sql } from "drizzle-orm";
import { Clock, Context, DateTime, Effect, FiberMap, Layer } from "effect";
import { type ContinueKept, type KeepPaused, RangeNotCaptured } from "@slipstream/api";
import {
  ChannelId,
  DAY,
  defaultExtraTime,
  epochMs,
  type Instant,
  isWatched,
  type KeptShow,
  KeptShowId,
  keptStretch,
  MINUTE,
  type User,
} from "@slipstream/domain";
import { overlapping } from "../captures/segments.ts";
import { toUser } from "../auth/service.ts";
import { Db } from "../db/client.ts";
import { captures, keptShows, segments, users } from "../db/schema.ts";
import { Guide } from "../guide/service.ts";
import { loadViewer, requireChannel, seesAllOnChannels } from "../household/viewer.ts";
import { newId } from "../ids.ts";
import { Recorder } from "../recorder/engine.ts";
import { loadLiveKeep, Settings } from "../settings/service.ts";
import { type LiveSession, Playback } from "../playback/service.ts";
import {
  deleteKept,
  keptById,
  type KeptRow,
  loadKept,
  ownKept,
  putKept,
  seesKept,
} from "./store.ts";

/** Live playback goes on by itself only with this much of the rewind window left. */
const LIVE_MARGIN_MS = 5 * MINUTE;
/** How far the picture may be from the spot reported: a player only estimates its wall clock. */
const SPOT_TOLERANCE_MS = MINUTE / 2;
/** How often a held channel is touched; the recorder lets an untouched one go after a minute. */
const TOUCH_EVERY_MS = 20_000;
/** How soon a hold is tried again after a recording took the stream. */
const RETRY_EVERY_MS = 30_000;

/** Live TV watched for this long on a kept show's channel has taken its place. */
const WATCHED_LIVE_MS = 2 * MINUTE;
/** How often kept shows that are done are looked for. */
const SWEEP_EVERY = "20 seconds";

/** Whether less than a minute is left, as for a recording. */
const isDone = (row: KeptRow, now: number): boolean =>
  isWatched({ finished: row.toMs <= now, leftMs: row.toMs - row.spotMs });

/** The name a kept show holds its channel under. */
const holderOf = (id: string) => `kept:${id}`;

/**
 * Holds a kept show's channel like a live viewer until the show has ended or `stillKept` says it
 * is gone, whenever it is `allowed` one of its viewer's streams. A recording may take the stream,
 * as from any viewer; the hold tries again until then.
 */
export const holdUntilEnded = (
  recorder: Pick<Recorder["Service"], "acquireLive" | "touchLive" | "releaseLive">,
  stillKept: Effect.Effect<boolean>,
  allowed: Effect.Effect<boolean>,
  show: { readonly id: string; readonly channelId: string; readonly toMs: number },
): Effect.Effect<void> => {
  const holder = holderOf(show.id);
  return Effect.gen(function* () {
    while (yield* stillKept) {
      const may = yield* allowed;
      if (!may) yield* recorder.releaseLive(holder);
      const held =
        may &&
        ((yield* recorder.touchLive(holder)) ||
          (yield* recorder.acquireLive(ChannelId.make(show.channelId), holder).pipe(
            Effect.as(true),
            Effect.catchTag("RecorderFailed", (error) =>
              Effect.logInfo("No stream for a paused show's channel; trying again").pipe(
                Effect.annotateLogs({ channelId: show.channelId, reason: error.reason }),
                Effect.as(false),
              ),
            ),
          )));
      const left = show.toMs - (yield* Clock.currentTimeMillis);
      if (left <= 0) return;
      yield* Effect.sleep(Math.min(left, held ? TOUCH_EVERY_MS : RETRY_EVERY_MS));
    }
  }).pipe(Effect.ensuring(recorder.releaseLive(holder)));
};

const toKept = (row: KeptRow): KeptShow => ({
  id: KeptShowId.make(row.id),
  channelId: ChannelId.make(row.channelId),
  ...(row.title === null ? {} : { title: row.title }),
  ...(row.subtitle === null ? {} : { subtitle: row.subtitle }),
  from: DateTime.makeUnsafe(row.fromMs),
  to: DateTime.makeUnsafe(row.toMs),
  spot: DateTime.makeUnsafe(row.spotMs),
  pausedAt: DateTime.makeUnsafe(row.pausedAt),
  keepUntil: DateTime.makeUnsafe(row.keepUntil),
});

const makeKeptShows = Effect.gen(function* () {
  const { read, write } = yield* Db;
  const recorder = yield* Recorder;
  const guide = yield* Guide;
  const settings = yield* Settings;
  const playback = yield* Playback;
  const holds = yield* FiberMap.make<string>();

  const keepDays = Effect.map(loadLiveKeep(read), (live) => live.keepPausedDays ?? 0);

  /** Whether a show's channel may run for its owner; of several, the latest pauses come first. */
  const allowed = (row: KeptRow) =>
    Effect.gen(function* () {
      const [owner] = yield* read
        .select()
        .from(users)
        .where(eq(users.id, row.userId))
        .pipe(Effect.orDie);
      if (owner === undefined) return false;
      const viewer = yield* loadViewer(read, toUser(owner));
      const now = yield* Clock.currentTimeMillis;
      const later = (yield* loadKept(read, row.userId)).filter(
        (other) => other.toMs > now && other.pausedAt > row.pausedAt,
      );
      return (
        seesKept(viewer, row, now) && (yield* playback.mayHold(viewer, row.channelId, later.length))
      );
    });

  const hold = (row: KeptRow) =>
    FiberMap.run(
      holds,
      row.id,
      holdUntilEnded(
        recorder,
        Effect.map(keptById(read, row.id), (found) => found !== undefined),
        allowed(row),
        row,
      ),
    );

  const letGo = (id: string) => Effect.andThen(deleteKept(write, id), FiberMap.remove(holds, id));

  const own = (actor: User, id: string) =>
    Effect.flatMap(loadViewer(read, actor), (viewer) => ownKept(read, viewer, id));

  /** The start of the oldest piece of a channel inside `[fromMs, toMs)`; undefined without one. */
  const capturedFrom = (channelId: string, fromMs: number, toMs: number) =>
    read
      .select({ startMs: segments.startMs })
      .from(segments)
      .innerJoin(captures, eq(captures.id, segments.captureId))
      .where(overlapping(channelId, fromMs, toMs))
      .orderBy(asc(segments.startMs))
      .limit(1)
      .pipe(
        Effect.map((rows) => rows[0]?.startMs),
        Effect.orDie,
      );

  /** How much of a channel there is to play inside `[fromMs, toMs)`, in ms. */
  const capturedMs = (channelId: string, fromMs: number, toMs: number) =>
    read
      .select({
        ms: sql<number>`coalesce(sum(min(${segments.startMs} + ${segments.durationMs}, ${toMs}) - ${segments.startMs}), 0)`.mapWith(
          Number,
        ),
      })
      .from(segments)
      .innerJoin(captures, eq(captures.id, segments.captureId))
      .where(overlapping(channelId, fromMs, toMs))
      .pipe(
        Effect.map((rows) => rows[0]?.ms ?? 0),
        Effect.orDie,
      );

  const keep = Effect.fn("KeptShows.keep")(function* (actor: User, request: KeepPaused) {
    const days = yield* keepDays;
    if (days === 0) return null;
    const { channelId } = request;
    const viewer = yield* loadViewer(read, actor);
    yield* requireChannel(viewer, channelId);
    const now = yield* Clock.currentTimeMillis;
    const spotMs = epochMs(request.spot);
    // A profile limited to some recordings sees no more of a channel than live TV goes back.
    const floor = seesAllOnChannels(viewer) ? 0 : now - (yield* recorder.dvrWindowMs);
    const near = yield* capturedFrom(
      channelId,
      spotMs - SPOT_TOLERANCE_MS,
      spotMs + SPOT_TOLERANCE_MS,
    );
    if (near === undefined || spotMs < floor) {
      return yield* new RangeNotCaptured({
        channelId,
        range: { start: request.spot, end: request.spot },
      });
    }
    const [programme] = yield* guide.between(spotMs, spotMs + 1, [channelId]);
    const afterMs =
      programme === undefined
        ? 0
        : defaultExtraTime((yield* settings.recording).extraTime, {
            channelIds: [channelId],
            categories: programme.categories,
          }).padding.afterMinutes * MINUTE;
    const stretch = keptStretch({
      spotMs,
      capturedFromMs: floor,
      afterMs,
      programme:
        programme === undefined
          ? undefined
          : { startMs: epochMs(programme.start), endMs: epochMs(programme.end) },
    });
    const fromMs = Math.max(
      stretch.fromMs,
      (yield* capturedFrom(channelId, stretch.fromMs, spotMs + SPOT_TOLERANCE_MS)) ?? near,
    );
    const row: KeptRow = {
      id: newId(),
      userId: actor.id,
      channelId,
      title: programme?.title ?? null,
      subtitle: programme?.subtitle ?? null,
      fromMs,
      toMs: stretch.toMs,
      // Players count a place from the start in what there is to play, without what is missing.
      spotMs: fromMs + (yield* capturedMs(channelId, fromMs, spotMs)),
      pausedAt: now,
      keepUntil: now + days * DAY,
    };
    // The channel's earlier one goes with this; its hold ends as it finds itself gone.
    yield* putKept(write, row);
    if (row.toMs > now) yield* hold(row);
    return toKept(row);
  });

  const list = (actor: User) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const viewer = yield* loadViewer(read, actor);
      return (yield* loadKept(read, actor.id))
        .filter((row) => seesKept(viewer, row, now) && !isDone(row, now))
        .map(toKept);
    });

  /** Whether live TV still goes back to the spot. */
  const inWindow = (row: KeptRow) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const oldestMs = now - (yield* recorder.dvrWindowMs) + LIVE_MARGIN_MS;
      // Only a running channel surely still has the spot: a stopped one's buffer goes soon, and
      // after a restart of the server it begins anew.
      return (yield* recorder.liveWindows).some(
        (window) =>
          window.channelId === row.channelId &&
          window.toMs === undefined &&
          row.spotMs >= Math.max(window.fromMs, oldestMs),
      );
    });

  const goOn = (actor: User, id: string) =>
    Effect.gen(function* () {
      const row = yield* own(actor, id);
      if (!(yield* inWindow(row))) {
        return { _tag: "Kept", show: toKept(row) } satisfies ContinueKept;
      }
      yield* letGo(id);
      return { _tag: "Live" } satisfies ContinueKept;
    });

  const saveSpot = (actor: User, id: string, spot: Instant) =>
    Effect.gen(function* () {
      const row = yield* own(actor, id);
      const days = yield* keepDays;
      yield* write
        .update(keptShows)
        .set({
          spotMs: Math.min(row.toMs, Math.max(row.fromMs, epochMs(spot))),
          ...(days === 0 ? {} : { keepUntil: (yield* Clock.currentTimeMillis) + days * DAY }),
        })
        .where(eq(keptShows.id, id))
        .pipe(Effect.orDie);
    });

  /**
   * Lets go of the shows with nothing left to come back to: watched and no longer playing, or
   * their profile has been watching the channel live since, which can still go back to the spot.
   */
  const dropDone = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const open = yield* playback.openSources;
    const rows = yield* read.select().from(keptShows).pipe(Effect.orDie);
    for (const row of rows) {
      const playing = open.some(({ source }) => source._tag === "Kept" && source.keptId === row.id);
      const live = open.some(
        ({ source, userId, createdAt }) =>
          source._tag === "Live" &&
          source.channelId === row.channelId &&
          userId === row.userId &&
          // Not the player that paused it, which still shows the channel as live.
          createdAt > row.pausedAt &&
          now - createdAt >= WATCHED_LIVE_MS,
      );
      if ((isDone(row, now) && !playing) || (live && (yield* inWindow(row)))) {
        yield* letGo(row.id);
      }
    }
  });
  yield* dropDone.pipe(
    Effect.catchCause((cause) => Effect.logError("Looking for finished kept shows failed", cause)),
    Effect.delay(SWEEP_EVERY),
    Effect.forever,
    Effect.forkScoped,
  );

  // After a restart, the channels of shows still on air are held again.
  const now = yield* Clock.currentTimeMillis;
  const rows = yield* read.select().from(keptShows).pipe(Effect.orDie);
  yield* Effect.forEach(
    rows.filter((row) => row.toMs > now && row.keepUntil > now),
    hold,
    { discard: true },
  );

  return {
    /** Keeps the show at a paused spot; `null` while the setting is off. */
    keep,
    /** The actor's own, the newest pause first. */
    list,
    /** Whether a paused player goes on live (the show is then no longer kept) or plays the kept show. */
    goOn,
    saveSpot,
    dropDone,
    /** The kept shows as the streams overview lists them, under the name they hold a channel by. */
    holders: read
      .select()
      .from(keptShows)
      .pipe(
        Effect.map((kept) =>
          kept.map((row): LiveSession => ({
            id: holderOf(row.id),
            userId: row.userId,
            channelId: row.channelId,
            createdAt: row.pausedAt,
            deviceName: undefined,
            kept: { title: row.title ?? undefined, toMs: row.toMs },
          })),
        ),
        Effect.orDie,
      ),
    /** Lets go of the show holding a channel under this name; the caller checked who may. */
    stopHolder: (holder: string) => letGo(holder.slice(holderOf("").length)),
    remove: (actor: User, id: string) => Effect.andThen(own(actor, id), Effect.asVoid(letGo(id))),
  };
});

export class KeptShows extends Context.Service<KeptShows, Effect.Success<typeof makeKeptShows>>()(
  "@slipstream/server/KeptShows",
) {
  static readonly layer = Layer.effect(KeptShows, makeKeptShows);
}
