/**
 * The rows of kept shows (`kept_shows`): the stretch of the live cache someone paused for long,
 * and the place to go on from. One per profile and channel.
 */
import { asc, desc, eq, lte } from "drizzle-orm";
import { Clock, Effect, Layer } from "effect";
import { NotFound } from "@slipstream/api";
import { ChannelId, REWIND_WINDOW_MS } from "@slipstream/domain";
import { KeptStretches } from "@slipstream/recorder";
import { type Database, Db } from "../db/client.ts";
import { keptShows } from "../db/schema.ts";
import { seesAllOnChannels, seesChannel, type Viewer } from "../household/viewer.ts";

export type KeptRow = typeof keptShows.$inferSelect;

/** The kept shows of a profile, the newest pause first. */
export const loadKept = (db: Database, userId: string): Effect.Effect<ReadonlyArray<KeptRow>> =>
  db
    .select()
    .from(keptShows)
    .where(eq(keptShows.userId, userId))
    .orderBy(desc(keptShows.pausedAt))
    .pipe(Effect.orDie);

export const keptById = (db: Database, id: string): Effect.Effect<KeptRow | undefined> =>
  db
    .select()
    .from(keptShows)
    .where(eq(keptShows.id, id))
    .pipe(
      Effect.map((rows) => rows[0]),
      Effect.orDie,
    );

/** Stores a kept show in place of the profile's earlier one on that channel. */
export const putKept = (db: Database, row: KeptRow): Effect.Effect<void> =>
  db
    .insert(keptShows)
    .values(row)
    .onConflictDoUpdate({ target: [keptShows.userId, keptShows.channelId], set: row })
    .pipe(Effect.asVoid, Effect.orDie);

/**
 * Whether the viewer may still play their kept show: its days aren't over, they see the channel,
 * and a profile limited to some recordings gets no more of it than live TV went back then.
 */
export const seesKept = (viewer: Viewer, row: KeptRow, now: number): boolean =>
  row.keepUntil > now &&
  seesChannel(viewer, row.channelId) &&
  (seesAllOnChannels(viewer) || row.fromMs >= row.pausedAt - REWIND_WINDOW_MS);

/** The viewer's own kept show, while they may play it ({@link seesKept}); else `NotFound`. */
export const ownKept = (
  db: Database,
  viewer: Viewer,
  id: string,
): Effect.Effect<KeptRow, NotFound> =>
  Effect.gen(function* () {
    const row = yield* keptById(db, id);
    if (
      row === undefined ||
      row.userId !== viewer.user.id ||
      !seesKept(viewer, row, yield* Clock.currentTimeMillis)
    ) {
      return yield* new NotFound({ entity: "keptShow", id });
    }
    return row;
  });

export const deleteKept = (db: Database, id: string): Effect.Effect<void> =>
  db.delete(keptShows).where(eq(keptShows.id, id)).pipe(Effect.asVoid, Effect.orDie);

/** The kept shows as the clean-up of the live cache and the disk guard see them. */
export const KeptStretchesLive = Layer.effect(
  KeptStretches,
  Effect.gen(function* () {
    const { read, write } = yield* Db;
    return KeptStretches.of({
      ranges: Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        yield* write.delete(keptShows).where(lte(keptShows.keepUntil, now));
        const rows = yield* read.select().from(keptShows);
        return rows.map((row) => ({
          channelId: ChannelId.make(row.channelId),
          fromMs: row.fromMs,
          toMs: row.toMs,
        }));
      }).pipe(Effect.orDie),
      dropOldest: Effect.gen(function* () {
        const [oldest] = yield* (
          read
            .select({ id: keptShows.id })
            .from(keptShows)
            // Every place saved moves the end of its days on.
            .orderBy(asc(keptShows.keepUntil))
            .limit(1)
        );
        if (oldest === undefined) return false;
        yield* write.delete(keptShows).where(eq(keptShows.id, oldest.id));
        yield* Effect.logWarning("Little disk space: a paused show is no longer kept");
        return true;
      }).pipe(Effect.orDie),
    });
  }),
);
