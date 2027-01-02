/**
 * Who is asking, in household terms (SPEC 7.8): the signed-in user plus whether they are a
 * household profile or a guest, and what their access policy lets them see and do. Services
 * filter and refuse with it; admins always have full access.
 */
import { and, asc, eq, notExists } from "drizzle-orm";
import { Effect } from "effect";
import { Forbidden, NotFound } from "@slipstream/api";
import {
  type AccessPolicy,
  type AccountKind,
  canSeeChannel,
  canSeeOwners,
  type ChannelId,
  type CollectionId,
  type CollectionSubject,
  fullAccess,
  isLineupLimited,
  placeInCollection,
  type Recording,
  type User,
  type UserId,
} from "@slipstream/domain";
import type { Database, Transaction } from "../db/client.ts";
import { channelStreams, recordingOwners, recordings, sourceStreams, users } from "../db/schema.ts";
import { loadCollections, loadRuleCollections } from "../recordings/store.ts";

/** The caller with their account kind and effective access policy. */
export interface Viewer {
  readonly user: User;
  readonly kind: AccountKind;
  /**
   * Effective policy: always {@link fullAccess} for admins; `channelIds` holds the channels of
   * its sources and groups too, and none of a group it is kept from ({@link withLineup}).
   */
  readonly access: AccessPolicy;
  /** The profile only leaves groups out: a series recording may go by every channel. */
  readonly anyChannel?: boolean;
  /**
   * Channels no source carries any more, for a profile limited to sources or groups: it sees its own
   * recordings there and nothing else, or they would vanish from its library with the channel.
   */
  readonly droppedChannels?: ReadonlySet<string>;
}

/** The effective policy of an account row: admins are never restricted. */
export const effectiveAccess = (
  role: User["role"],
  stored: AccessPolicy | null | undefined,
): AccessPolicy => (role === "admin" ? fullAccess : (stored ?? fullAccess));

/**
 * The policy with the channels its sources and groups hold now as its `channelIds`, without those
 * of the groups left out, so every check goes by channels alone; with the
 * {@link Viewer.droppedChannels} the profile has recordings on. A channel's group is its first
 * stream's, as in the channel list (`loadChannelGroups`).
 */
const withLineup = (db: Database | Transaction, userId: string, access: AccessPolicy) =>
  Effect.gen(function* () {
    if (!isLineupLimited(access)) return { access };
    const streams = yield* db
      .select({
        id: channelStreams.channelId,
        sourceId: sourceStreams.sourceId,
        group: sourceStreams.group,
      })
      .from(channelStreams)
      .innerJoin(sourceStreams, eq(sourceStreams.id, channelStreams.sourceStreamId))
      .orderBy(asc(channelStreams.priority));
    const groupOf = new Map<string, string | null>();
    for (const row of streams) if (!groupOf.has(row.id)) groupOf.set(row.id, row.group);
    const sources = new Set<string>(access.sourceIds);
    const groups = new Set<string | null | undefined>(access.groups);
    const left = new Set<string | null | undefined>(access.exceptGroups);
    const anyChannel = access.channelIds === undefined && sources.size === 0 && groups.size === 0;
    const held = streams.filter(
      (row) => anyChannel || sources.has(row.sourceId) || groups.has(groupOf.get(row.id)),
    );
    const ids = new Set([...(access.channelIds ?? []), ...held.map((row) => row.id as ChannelId)]);
    const dropped = yield* db
      .selectDistinct({ id: recordings.channelId })
      .from(recordings)
      .innerJoin(recordingOwners, eq(recordingOwners.recordingId, recordings.id))
      .where(
        and(
          eq(recordingOwners.userId, userId),
          notExists(
            db
              .select({ id: channelStreams.id })
              .from(channelStreams)
              .where(eq(channelStreams.channelId, recordings.channelId)),
          ),
        ),
      );
    // A picked channel without streams has no group to go by: it stays out with the groups left out.
    const seen = (id: string) => left.size === 0 || (groupOf.has(id) && !left.has(groupOf.get(id)));
    return {
      access: { ...access, channelIds: [...ids].filter(seen) },
      anyChannel,
      droppedChannels: new Set<string>(dropped.map((row) => row.id)),
    };
  });

/** Whether someone sees recordings of these owners on the channel. */
const seesOnChannel = (
  { access, droppedChannels }: Pick<Viewer, "access" | "droppedChannels">,
  userId: UserId,
  recording: { readonly channelId: ChannelId; readonly ownerIds: ReadonlyArray<UserId> },
): boolean =>
  canSeeChannel(access, recording.channelId)
    ? canSeeOwners(access, userId, recording.ownerIds)
    : droppedChannels?.has(recording.channelId) === true && recording.ownerIds.includes(userId);

/** Loads the caller's kind and access. A user deleted mid-request counts as a guest without access. */
export const loadViewer = (db: Database, user: User): Effect.Effect<Viewer> =>
  Effect.gen(function* () {
    const [row] = yield* db
      .select({ kind: users.kind, access: users.access })
      .from(users)
      .where(eq(users.id, user.id));
    if (row === undefined) {
      return {
        user,
        kind: "guest" as const,
        access: { channelIds: [], collectionIds: [], mayRecord: false },
      };
    }
    const seen = yield* withLineup(db, user.id, effectiveAccess(user.role, row.access));
    return { user, kind: row.kind, ...seen };
  }).pipe(Effect.orDie);

/** Whether the viewer sees the channel. */
export const seesChannel = (viewer: Viewer, channelId: string): boolean =>
  canSeeChannel(viewer.access, channelId as ChannelId);

/** `seesChannel` for asking about a whole guide: a limited profile's channels are looked up once. */
export const channelCheck = ({ access }: Viewer): ((channelId: string) => boolean) => {
  if (access.channelIds === undefined) return () => true;
  const seen = new Set<string>(access.channelIds);
  return (channelId) => seen.has(channelId);
};

/** Whether the viewer sees the collection in the library. */
export const seesCollection = (viewer: Viewer, collectionId: string): boolean =>
  viewer.access.collectionIds === undefined ||
  viewer.access.collectionIds.includes(collectionId as CollectionId);

/** Whether the policy shows every recording on the channels the viewer sees. */
export const seesAllOnChannels = (viewer: Viewer): boolean =>
  viewer.access.collectionIds === undefined && viewer.access.ownRecordingsOnly !== true;

/** Whether the viewer sees everything without looking at a recording: admins and full access. */
const seesAllRecordings = (viewer: Viewer): boolean =>
  viewer.user.role === "admin" ||
  (viewer.access.channelIds === undefined && seesAllOnChannels(viewer));

/** Whether the viewer's policy shows recordings with these owners (`ownRecordingsOnly`). */
export const seesOwners = (viewer: Viewer, ownerIds: ReadonlyArray<UserId>): boolean =>
  canSeeOwners(viewer.access, viewer.user.id, ownerIds);

/**
 * The collection each recording sits in today (pinned, its rule's, or the best matcher), by
 * recording id; absent for automatic groups. Access checks go by it, and only here.
 */
const placedCollections = (db: Database, list: ReadonlyArray<Recording>, timeZone: string) =>
  Effect.gen(function* () {
    const result = new Map<string, CollectionId>();
    if (list.length === 0) return result;
    const all = yield* loadCollections(db);
    const byRule = yield* loadRuleCollections(db);
    for (const recording of list) {
      const placed = placeInCollection(all, recording, {
        timeZone,
        ruleCollectionId: recording.ruleId === undefined ? undefined : byRule.get(recording.ruleId),
      });
      if (placed !== undefined) result.set(recording.id, placed.collection.id);
    }
    return result;
  });

/** A recording, or anything that carries one (the store's `StoredRecording`). */
type HasRecording = Recording | { readonly recording: Recording };

const recordingOf = (item: HasRecording): Recording =>
  "recording" in item ? item.recording : item;

/**
 * The recordings among `list` the viewer sees (SPEC 7.8): those on a channel they see, their own
 * when the profile is limited to those, and, for a collection-limited profile, placed today in one of their collections. Admins and profiles
 * without limits see all without a query; a channel-limited profile needs no placement; the
 * placement of the rest is worked out in one batch. Order is kept.
 */
export const visibleRecordings = <A extends HasRecording>(
  db: Database,
  viewer: Viewer,
  list: ReadonlyArray<A>,
  timeZone: string,
): Effect.Effect<Array<A>> =>
  Effect.gen(function* () {
    if (seesAllRecordings(viewer)) return [...list];
    const onSeenChannels = list.filter((item) => {
      const recording = recordingOf(item);
      return seesOnChannel(viewer, viewer.user.id, recording);
    });
    if (viewer.access.collectionIds === undefined) return onSeenChannels;
    const placed = yield* placedCollections(db, onSeenChannels.map(recordingOf), timeZone);
    return onSeenChannels.filter((item) => {
      const collectionId = placed.get(recordingOf(item).id);
      return collectionId !== undefined && seesCollection(viewer, collectionId);
    });
  }).pipe(Effect.orDie);

/** What deciding whether someone sees a recording reads from it; planned airings fit too. */
export type SeenSubject = Omit<CollectionSubject, "labels"> & {
  readonly labels?: ReadonlyArray<string> | undefined;
  readonly ownerIds: ReadonlyArray<UserId>;
};

/**
 * `seesRecording` for everyone at once, without a query per question: what planning needs to
 * ask "may this person see that copy?" for every owner and every candidate (recording model
 * §3.6). The same rule as {@link visibleRecordings}: admins and profiles without limits see all;
 * otherwise the channel must be theirs and, for a collection-limited profile, the placement too.
 * Unknown people see nothing.
 */
export const loadRecordingSeer = (db: Database | Transaction, timeZone: string) =>
  Effect.gen(function* () {
    const rows = yield* db
      .select({ id: users.id, role: users.role, access: users.access })
      .from(users);
    const seenBy = new Map<string, Pick<Viewer, "access" | "droppedChannels">>();
    for (const row of rows) {
      const access = effectiveAccess(row.role, row.access);
      seenBy.set(row.id, yield* withLineup(db, row.id, access));
    }
    const all = yield* loadCollections(db);
    const byRule = yield* loadRuleCollections(db);
    const seesChannelOf = (userId: string, channelId: ChannelId): boolean => {
      const seen = seenBy.get(userId);
      return seen !== undefined && canSeeChannel(seen.access, channelId);
    };
    const sees = (userId: string, recording: SeenSubject): boolean => {
      const seen = seenBy.get(userId);
      if (seen === undefined || !seesOnChannel(seen, userId as UserId, recording)) return false;
      const { access } = seen;
      if (access.collectionIds === undefined) return true;
      const placed = placeInCollection(
        all,
        { ...recording, labels: recording.labels ?? [] },
        {
          timeZone,
          ruleCollectionId:
            recording.ruleId === undefined ? undefined : byRule.get(recording.ruleId),
        },
      );
      return placed !== undefined && access.collectionIds.includes(placed.collection.id);
    };
    return { sees, seesChannel: seesChannelOf };
  }).pipe(Effect.orDie);

/** Whether the viewer sees one recording; see {@link visibleRecordings}. */
export const seesRecording = (
  db: Database,
  viewer: Viewer,
  recording: HasRecording,
  timeZone: string,
): Effect.Effect<boolean> =>
  Effect.map(visibleRecordings(db, viewer, [recording], timeZone), (seen) => seen.length > 0);

/** Fails with `NotFound` (entity `channel`) when the viewer may not see the channel. */
export const requireChannel = (viewer: Viewer, channelId: string): Effect.Effect<void, NotFound> =>
  seesChannel(viewer, channelId)
    ? Effect.void
    : Effect.fail(new NotFound({ entity: "channel", id: channelId }));

/** Fails with `Forbidden` unless the viewer may schedule recordings and create rules. */
export const requireMayRecord = (viewer: Viewer): Effect.Effect<void, Forbidden> =>
  viewer.access.mayRecord ? Effect.void : Effect.fail(new Forbidden());

/**
 * Checks the collection a recording or rule of the viewer goes to: a collection-limited profile
 * must name one of its own collections, because anything else would vanish from its library.
 */
export const requireOwnDestination = (
  viewer: Viewer,
  collectionId: string | undefined,
): Effect.Effect<void, Forbidden> =>
  viewer.access.collectionIds === undefined ||
  (collectionId !== undefined && seesCollection(viewer, collectionId))
    ? Effect.void
    : Effect.fail(new Forbidden());
