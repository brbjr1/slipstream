/**
 * The lineup's shared writes and reads, used inside the sources refresh and the channel and
 * source services alike: which channels are live, the numbers in use, and turning streams into
 * channels (copies of one channel become one channel; a stream with the guide id of an existing
 * channel joins it as its last fallback).
 */
import { and, asc, eq, inArray, isNotNull, isNull, ne, notInArray, sql } from "drizzle-orm";
import { Effect } from "effect";
import {
  type Channel,
  ChannelId,
  groupVariants,
  importNumber,
  type LogoFrom,
} from "@slipstream/domain";
import type { Database, Transaction } from "../db/client.ts";
import { chunks, opt } from "../db/codec.ts";
import {
  channels,
  channelStreams,
  guideChannels,
  type programmes,
  recordings,
  type sources,
  sourceStreams,
} from "../db/schema.ts";
import { newId } from "../ids.ts";
import { parseChannelNumber, parseSourceNumber } from "../sources/mapping.ts";

type ChannelRow = typeof channels.$inferSelect;
type StreamRow = Pick<
  typeof sourceStreams.$inferSelect,
  "id" | "name" | "tvgId" | "logoUrl" | "channelNumber"
>;

/**
 * A channel row as the API shows it. Without a logo of its own (from the playlist or set by
 * hand) it takes its guide channel's icon, when the guide has one.
 */
export const toChannel = (row: ChannelRow, guideIcons?: ReadonlyMap<string, string>): Channel => ({
  id: ChannelId.make(row.id),
  name: row.name,
  ...opt("number", row.number),
  ...opt("subNumber", row.subNumber),
  ...opt(
    "logoUrl",
    row.logoUrl ??
      (row.guideChannelId === null ? null : (guideIcons?.get(row.guideChannelId) ?? null)),
  ),
  ...opt("guideChannelId", row.guideChannelId),
  favourite: row.favourite,
  hidden: row.hidden,
});

/** Each guide channel's icon by its XMLTV id, the first source's when several list it. */
export const loadGuideIcons = (db: Database) =>
  db
    .select({ xmltvId: guideChannels.xmltvId, iconUrl: guideChannels.iconUrl })
    .from(guideChannels)
    .pipe(
      Effect.map((rows) => {
        const icons = new Map<string, string>();
        for (const row of rows) {
          if (row.iconUrl !== null && !icons.has(row.xmltvId)) icons.set(row.xmltvId, row.iconUrl);
        }
        return icons;
      }),
      Effect.orDie,
    );

/** Each channel's group: the one of its first stream. */
export const loadChannelGroups = (db: Database) =>
  db
    .select({ channelId: channelStreams.channelId, group: sourceStreams.group })
    .from(channelStreams)
    .innerJoin(sourceStreams, eq(sourceStreams.id, channelStreams.sourceStreamId))
    .orderBy(asc(channelStreams.priority))
    .pipe(
      Effect.map((rows) => {
        const groups = new Map<string, string | null>();
        for (const row of rows) {
          if (!groups.has(row.channelId)) groups.set(row.channelId, row.group);
        }
        return groups;
      }),
      Effect.orDie,
    );

/** SQL condition: a channel nobody removed. */
export const liveChannel = isNull(channels.removedAt);

/** SQL join condition: a guide's programmes on the live channels that carry its guide channel. */
export const onLiveChannel = (guideChannelId: typeof programmes.guideChannelId) =>
  and(eq(channels.guideChannelId, guideChannelId), liveChannel);

/** The whole numbers live channels hold. */
export const takenNumbers = (db: Database | Transaction) =>
  db
    .select({ number: channels.number })
    .from(channels)
    .where(and(liveChannel, sql`${channels.number} IS NOT NULL`, isNull(channels.subNumber)))
    .pipe(
      Effect.map(
        (rows) => new Set(rows.flatMap((row) => (row.number === null ? [] : [row.number]))),
      ),
      Effect.orDie,
    );

/**
 * Every live channel with the guide ids it is known by (its guide channel and its streams'
 * tvg-ids), in one query.
 */
export const matchableChannels = (db: Database | Transaction) =>
  db
    .select({
      id: channels.id,
      name: channels.name,
      number: channels.number,
      guideChannelId: channels.guideChannelId,
      tvgId: sourceStreams.tvgId,
    })
    .from(channels)
    .leftJoin(channelStreams, eq(channelStreams.channelId, channels.id))
    .leftJoin(sourceStreams, eq(sourceStreams.id, channelStreams.sourceStreamId))
    .where(liveChannel)
    .pipe(
      Effect.map((rows) => {
        const byId = new Map<
          string,
          { id: string; name: string; number: number | null; guideIds: Set<string> }
        >();
        for (const row of rows) {
          const known = byId.get(row.id) ?? {
            id: row.id,
            name: row.name,
            number: row.number,
            guideIds: new Set<string>(),
          };
          if (row.guideChannelId !== null) known.guideIds.add(row.guideChannelId);
          if (row.tvgId !== null) known.guideIds.add(row.tvgId);
          byId.set(row.id, known);
        }
        return [...byId.values()].map((channel) => ({
          ...channel,
          guideIds: [...channel.guideIds],
        }));
      }),
      Effect.orDie,
    );

/** Appends streams to a channel's fallback order, after the ones it has. */
export const appendStreams = (
  tx: Transaction,
  channelId: string,
  streamIds: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    if (streamIds.length === 0) return;
    const [last] = yield* (
      tx
        // SQLite hands raw aggregates back as BigInt.
        .select({ priority: sql<number | bigint | null>`max(${channelStreams.priority})` })
        .from(channelStreams)
        .where(eq(channelStreams.channelId, channelId))
    );
    const start =
      last?.priority === null || last?.priority === undefined ? 0 : Number(last.priority) + 1;
    yield* tx.insert(channelStreams).values(
      streamIds.map((sourceStreamId, index) => ({
        id: newId(),
        channelId,
        sourceStreamId,
        priority: start + index,
      })),
    );
  });

/** A full number as one key: "2.1" and "2" are different numbers. */
const keyOf = (at: Pick<ChannelRow, "number" | "subNumber">) => `${at.number}.${at.subNumber ?? 0}`;

/**
 * Gives every live channel whose first stream is `sourceId`'s the number that source lists it
 * under. A number another channel holds, or that two of them share, stays with the first in the
 * lineup; the channel left without it keeps the one it has.
 */
export const applySourceNumbers = (tx: Transaction, sourceId: string) =>
  Effect.gen(function* () {
    const rows = yield* tx
      .select({
        id: channels.id,
        number: channels.number,
        subNumber: channels.subNumber,
        sourceId: sourceStreams.sourceId,
        listed: sourceStreams.channelNumber,
      })
      .from(channels)
      .leftJoin(channelStreams, eq(channelStreams.channelId, channels.id))
      .leftJoin(sourceStreams, eq(sourceStreams.id, channelStreams.sourceStreamId))
      .where(liveChannel)
      .orderBy(
        asc(channelStreams.priority),
        sql`${channels.number} IS NULL`,
        asc(channels.number),
        asc(channels.subNumber),
        asc(channels.id),
      );
    const lineup = [
      ...new Map(rows.toReversed().map((row) => [row.id, row])).values(),
    ].toReversed();
    const moves = new Map(
      lineup.flatMap((row) => {
        const listed = row.sourceId === sourceId ? parseSourceNumber(row.listed) : undefined;
        return listed === undefined ? [] : [[row.id, listed] as const];
      }),
    );
    // Dropping a move leaves its channel on the number it has, which may block another move.
    for (let before = -1; before !== moves.size;) {
      before = moves.size;
      const held = new Set(lineup.filter((row) => !moves.has(row.id)).map(keyOf));
      for (const [id, listed] of moves) {
        const key = keyOf(listed);
        if (held.has(key)) moves.delete(id);
        held.add(key);
      }
    }
    for (const row of lineup) {
      const move = moves.get(row.id);
      if (move === undefined || keyOf(move) === keyOf(row)) continue;
      yield* tx.update(channels).set(move).where(eq(channels.id, row.id));
    }
  });

/** The live channels whose first stream is `sourceId`'s, in number order. */
const channelsOfSource = (tx: Transaction, sourceId: string) =>
  tx
    .select({
      id: channels.id,
      number: channels.number,
      logoUrl: channels.logoUrl,
      guideChannelId: channels.guideChannelId,
      streamLogo: sourceStreams.logoUrl,
      sourceId: sourceStreams.sourceId,
    })
    .from(channels)
    .innerJoin(channelStreams, eq(channelStreams.channelId, channels.id))
    .innerJoin(sourceStreams, eq(sourceStreams.id, channelStreams.sourceStreamId))
    .where(liveChannel)
    .orderBy(asc(channels.number), asc(channels.subNumber), asc(channelStreams.priority))
    .pipe(
      Effect.map((rows) => {
        const first = new Map<string, (typeof rows)[number]>();
        for (const row of rows) if (!first.has(row.id)) first.set(row.id, row);
        return [...first.values()].filter((row) => row.sourceId === sourceId);
      }),
    );

/**
 * Moves channels of `sourceId` to the numbers `wanted` gives them, in their present order. One
 * that is held (by a channel that does not move, or one placed before) goes to the next free
 * number up; a channel without a wanted number stays where it is.
 */
const renumber = (
  tx: Transaction,
  sourceId: string,
  wanted: (channel: { readonly id: string; readonly number: number | null }) => number | undefined,
) =>
  Effect.gen(function* () {
    const moving = (yield* channelsOfSource(tx, sourceId)).flatMap((row) => {
      const number = wanted(row);
      return number === undefined ? [] : [{ id: row.id, number }];
    });
    const ids = new Set(moving.map((row) => row.id));
    const others = yield* tx
      .select({ id: channels.id, number: channels.number })
      .from(channels)
      .where(and(liveChannel, isNull(channels.subNumber)));
    const held = new Set(others.filter((row) => !ids.has(row.id)).map((row) => row.number));
    let last = 0;
    for (const row of moving) {
      let number = Math.max(row.number, last + 1);
      while (held.has(number)) number += 1;
      last = number;
      yield* tx.update(channels).set({ number, subNumber: null }).where(eq(channels.id, row.id));
    }
  });

/** Numbers all of a source's channels from `start` on, in their present order. */
export const numberFrom = (tx: Transaction, sourceId: string, start: number) =>
  renumber(tx, sourceId, () => start);

/** Gives channels just added the lowest free numbers from `start` on. */
const numberAdded = (
  tx: Transaction,
  sourceId: string,
  start: number,
  added: ReadonlyArray<{ readonly id: string }>,
) => {
  const ids = new Set(added.map((row) => row.id));
  return ids.size === 0
    ? Effect.void
    : renumber(tx, sourceId, (channel) => (ids.has(channel.id) ? start : undefined));
};

/**
 * Moves the channels numbered from `before` on along with the start: 7012 becomes 8012, gaps
 * included. Lower ones were numbered by hand and stay.
 */
export const moveNumbers = (tx: Transaction, sourceId: string, before: number, start: number) =>
  renumber(tx, sourceId, ({ number }) =>
    number !== null && number >= before ? number - before + start : undefined,
  );

/**
 * Which logo a source's channels show: the guide's (a channel without a logo of its own shows
 * that one) or the playlist's, and the other one when it is missing. A logo set by hand, which
 * is none of its streams', stays.
 */
export const applySourceLogos = (tx: Transaction, sourceId: string, from: LogoFrom) =>
  Effect.gen(function* () {
    const icons = new Set(
      (yield* tx
        .select({ id: guideChannels.xmltvId, icon: guideChannels.iconUrl })
        .from(guideChannels)).flatMap((row) => (row.icon === null ? [] : [row.id])),
    );
    const listed = new Set(
      (yield* tx
        .select({ logo: sourceStreams.logoUrl })
        .from(sourceStreams)
        .where(eq(sourceStreams.sourceId, sourceId))).map((row) => row.logo),
    );
    for (const row of yield* channelsOfSource(tx, sourceId)) {
      if (row.logoUrl !== null && !listed.has(row.logoUrl)) continue;
      const guide = row.guideChannelId !== null && icons.has(row.guideChannelId);
      const logoUrl = from === "guide" && guide ? null : row.streamLogo;
      if (logoUrl === row.logoUrl) continue;
      yield* tx.update(channels).set({ logoUrl }).where(eq(channels.id, row.id));
    }
  });

/** What turning streams into channels did. */
export interface AddResult {
  readonly created: Array<ChannelRow>;
  readonly joined: Array<{ sourceStreamId: string; channelId: ChannelId; name: string }>;
}

/**
 * Turns streams into channels, inside the caller's transaction. Copies of one channel (same
 * channel key) become one channel with the best quality first and the rest as fallbacks. A
 * group whose stream has the tvg-id of exactly one existing channel joins that channel as its
 * last fallbacks instead. A new channel takes the playlist's number when it is free, else the
 * one after the highest in use; its guide channel is the stream's tvg-id when a guide lists it.
 * Streams already linked to a channel are skipped.
 */
const addStreamsAsChannels = (tx: Transaction, streams: ReadonlyArray<StreamRow>) =>
  Effect.gen(function* () {
    const result: AddResult = { created: [], joined: [] };
    if (streams.length === 0) return result;
    const linked = new Set<string>();
    for (const ids of chunks(
      streams.map((stream) => stream.id),
      500,
    )) {
      const rows = yield* tx
        .select({ id: channelStreams.sourceStreamId })
        .from(channelStreams)
        .where(inArray(channelStreams.sourceStreamId, [...ids]));
      for (const row of rows) linked.add(row.id);
    }
    const fresh = streams.filter((stream) => !linked.has(stream.id));
    if (fresh.length === 0) return result;

    const existing = yield* matchableChannels(tx);
    const names = new Map(existing.map((channel) => [channel.id, channel.name]));
    const byGuide = new Map<string, Set<string>>();
    const register = (guideId: string, channelId: string) =>
      byGuide.set(guideId, (byGuide.get(guideId) ?? new Set()).add(channelId));
    for (const channel of existing) {
      for (const guideId of channel.guideIds) register(guideId, channel.id);
    }
    const taken = yield* takenNumbers(tx);
    const guideIds = new Set(
      (yield* tx.selectDistinct({ id: guideChannels.xmltvId }).from(guideChannels)).map(
        (row) => row.id,
      ),
    );

    for (const group of groupVariants(fresh)) {
      const target = group
        .flatMap((stream) => {
          const ids = stream.tvgId === null ? undefined : byGuide.get(stream.tvgId);
          return ids !== undefined && ids.size === 1 ? [...ids] : [];
        })
        .at(0);
      if (target !== undefined) {
        yield* appendStreams(
          tx,
          target,
          group.map((stream) => stream.id),
        );
        const name = names.get(target) ?? "";
        for (const stream of group) {
          result.joined.push({
            sourceStreamId: stream.id,
            channelId: ChannelId.make(target),
            name,
          });
        }
        continue;
      }
      const [best] = group;
      if (best === undefined) continue;
      const wanted = group
        .map((stream) => parseChannelNumber(stream.channelNumber ?? undefined))
        .find((number) => number !== undefined);
      const number = importNumber(taken, wanted);
      taken.add(number);
      const guideChannelId =
        group.map((stream) => stream.tvgId).find((id) => id !== null && guideIds.has(id)) ?? null;
      const row: ChannelRow = {
        id: newId(),
        name: best.name,
        number,
        subNumber: null,
        logoUrl: group.map((stream) => stream.logoUrl).find((logo) => logo !== null) ?? null,
        guideChannelId,
        favourite: false,
        hidden: false,
        removedAt: null,
      };
      yield* tx.insert(channels).values(row);
      yield* appendStreams(
        tx,
        row.id,
        group.map((stream) => stream.id),
      );
      result.created.push(row);
      names.set(row.id, row.name);
      for (const stream of group) if (stream.tvgId !== null) register(stream.tvgId, row.id);
      if (guideChannelId !== null) register(guideChannelId, row.id);
    }
    return result;
  });

/**
 * Attaches streams with the tvg-id of exactly one live channel to that channel as its last
 * fallbacks (a refresh's new streams). Returns how many were attached.
 */
export const attachByGuide = (tx: Transaction, streams: ReadonlyArray<StreamRow>) =>
  Effect.gen(function* () {
    const withGuide = streams.filter((stream) => stream.tvgId !== null && stream.tvgId !== "");
    if (withGuide.length === 0) return 0;
    const existing = yield* matchableChannels(tx);
    const byGuide = new Map<string, Set<string>>();
    for (const channel of existing) {
      for (const guideId of channel.guideIds) {
        byGuide.set(guideId, (byGuide.get(guideId) ?? new Set()).add(channel.id));
      }
    }
    const byChannel = new Map<string, Array<string>>();
    for (const stream of withGuide) {
      const ids = byGuide.get(stream.tvgId ?? "");
      if (ids === undefined || ids.size !== 1) continue;
      const [channelId = ""] = ids;
      byChannel.set(channelId, [...(byChannel.get(channelId) ?? []), stream.id]);
    }
    for (const [channelId, streamIds] of byChannel) yield* appendStreams(tx, channelId, streamIds);
    return [...byChannel.values()].reduce((sum, ids) => sum + ids.length, 0);
  });

/**
 * Soft-removes channels inside a transaction: `removedAt` set, stream links dropped so the
 * streams return to their sources' pools. Recordings, captures, history and rules stay.
 */
export const softRemove = (tx: Transaction, ids: ReadonlyArray<string>, now: number) =>
  Effect.gen(function* () {
    if (ids.length === 0) return;
    yield* tx.delete(channelStreams).where(inArray(channelStreams.channelId, [...ids]));
    yield* tx
      .update(channels)
      .set({ removedAt: now })
      .where(inArray(channels.id, [...ids]));
  });

/**
 * Attaches other sources' streams of channels just added, by guide id: a second playlist of the
 * same provider may have been read before the channels were there.
 */
const attachCopies = (
  tx: Transaction,
  sourceId: string,
  added: ReadonlyArray<{ readonly id: string }>,
) =>
  Effect.gen(function* () {
    for (const ids of chunks(
      added.map((row) => row.id),
      500,
    )) {
      const guideIds = tx
        .select({ id: sourceStreams.tvgId })
        .from(sourceStreams)
        .innerJoin(channelStreams, eq(channelStreams.sourceStreamId, sourceStreams.id))
        .where(and(inArray(channelStreams.channelId, [...ids]), isNotNull(sourceStreams.tvgId)));
      const copies = yield* tx
        .select()
        .from(sourceStreams)
        .where(
          and(
            ne(sourceStreams.sourceId, sourceId),
            inArray(sourceStreams.tvgId, guideIds),
            notInArray(
              sourceStreams.id,
              tx.select({ id: channelStreams.sourceStreamId }).from(channelStreams),
            ),
          ),
        );
      yield* attachByGuide(tx, copies);
    }
  });

/** Turns streams into channels with the source's numbers, and gives them other sources' copies. */
export const addNumbered = (
  tx: Transaction,
  source: Pick<typeof sources.$inferSelect, "id" | "startNumber" | "useSourceNumbers">,
  streams: ReadonlyArray<StreamRow>,
) =>
  Effect.gen(function* () {
    const added = yield* addStreamsAsChannels(tx, streams);
    if (source.startNumber !== null && !source.useSourceNumbers) {
      yield* numberAdded(tx, source.id, source.startNumber, added.created);
    }
    yield* attachCopies(tx, source.id, added.created);
    return added;
  });

const DAY = 24 * 60 * 60 * 1000;

/**
 * Removes a source's streams its playlist has not listed for `days`, and the channels that have
 * no other stream; returns how many streams. A channel with something still to record keeps its
 * stream. Nothing goes while more than half of what the source gives channels is missing: that
 * is a broken playlist, not a changed one.
 */
export const removeGone = (tx: Transaction, sourceId: string, days: number, now: number) =>
  Effect.gen(function* () {
    const rows = yield* tx
      .select({
        streamId: sourceStreams.id,
        goneSince: sourceStreams.goneSince,
        channelId: channelStreams.channelId,
      })
      .from(sourceStreams)
      .innerJoin(channelStreams, eq(channelStreams.sourceStreamId, sourceStreams.id))
      .where(eq(sourceStreams.sourceId, sourceId));
    const missing = rows.filter((row) => row.goneSince !== null);
    if (missing.length * 2 > rows.length) return 0;
    const due = missing.filter((row) => (row.goneSince ?? now) <= now - days * DAY);
    if (due.length === 0) return 0;
    const planned = new Set(
      (yield* tx
        .select({ channelId: recordings.channelId })
        .from(recordings)
        .where(
          and(inArray(recordings.state, ["scheduled", "recording"]), isNull(recordings.hiddenAt)),
        )).map((row) => row.channelId),
    );
    const streams = due.filter((row) => !planned.has(row.channelId));
    for (const batch of chunks(streams, 500)) {
      const channelIds = [...new Set(batch.map((row) => row.channelId))];
      yield* tx.delete(sourceStreams).where(
        inArray(
          sourceStreams.id,
          batch.map((row) => row.streamId),
        ),
      );
      const left = new Set(
        (yield* tx
          .select({ id: channelStreams.channelId })
          .from(channelStreams)
          .where(inArray(channelStreams.channelId, channelIds))).map((row) => row.id),
      );
      yield* softRemove(
        tx,
        channelIds.filter((id) => !left.has(id)),
        now,
      );
    }
    return streams.length;
  });
