import { Schema } from "effect";
import { type AccessPolicy, isPin, Pin, pinLength, type Profile } from "./household.ts";
import type { ChannelId, CollectionId, SourceId } from "./ids.ts";
import { DAY } from "./time.ts";

/*
 * The logic of the profile and invite forms every client shares (SPEC §7.8): access policies as
 * tokens (no source, group or channel means every channel, no collection the whole library),
 * the PIN part of the profile form, and a profile's initials.
 */

/** One token of the "What they see" field, or (`except`) of the groups left out under it. */
export type AccessToken =
  | { readonly kind: "source"; readonly id: SourceId }
  /** A channel group, by its name. */
  | { readonly kind: "group"; readonly id: string }
  | { readonly kind: "except"; readonly id: string }
  | { readonly kind: "channel"; readonly id: ChannelId }
  | { readonly kind: "collection"; readonly id: CollectionId };

/** The tokens a policy shows, sources first, then groups and collections; those left out last. */
export const accessTokens = (access: AccessPolicy): AccessToken[] => [
  ...(access.sourceIds ?? []).map((id) => ({ kind: "source" as const, id })),
  ...(access.groups ?? []).map((id) => ({ kind: "group" as const, id })),
  ...(access.collectionIds ?? []).map((id) => ({ kind: "collection" as const, id })),
  ...(access.channelIds ?? []).map((id) => ({ kind: "channel" as const, id })),
  ...(access.exceptGroups ?? []).map((id) => ({ kind: "except" as const, id })),
];

/** A stable key for a token. */
export const tokenKey = (token: AccessToken): string => `${token.kind}:${token.id}`;

/**
 * The policy for a set of tokens: lists only for the halves that have tokens, so a guest with
 * just "Formel 1" sees every channel but only that collection. Sources and groups are always said,
 * none as an empty list: leaving them out would keep the stored ones.
 */
export const accessFromTokens = (
  tokens: readonly AccessToken[],
  rest: {
    readonly mayRecord: boolean;
    readonly maxStreams?: number | undefined;
    readonly ownRecordingsOnly?: boolean | undefined;
  },
): AccessPolicy => {
  const sourceIds = tokens.flatMap((token) => (token.kind === "source" ? [token.id] : []));
  const channelIds = tokens.flatMap((token) => (token.kind === "channel" ? [token.id] : []));
  const collectionIds = tokens.flatMap((token) => (token.kind === "collection" ? [token.id] : []));
  return {
    sourceIds,
    groups: tokens.flatMap((token) => (token.kind === "group" ? [token.id] : [])),
    exceptGroups: tokens.flatMap((token) => (token.kind === "except" ? [token.id] : [])),
    ...(channelIds.length > 0 ? { channelIds } : {}),
    ...(collectionIds.length > 0 ? { collectionIds } : {}),
    ...(rest.ownRecordingsOnly === true ? { ownRecordingsOnly: true } : {}),
    mayRecord: rest.mayRecord,
    ...(rest.maxStreams === undefined ? {} : { maxStreams: rest.maxStreams }),
  };
};

/** Adds a token unless it is there already. */
export const addToken = (tokens: readonly AccessToken[], token: AccessToken): AccessToken[] =>
  tokens.some((existing) => tokenKey(existing) === tokenKey(token))
    ? [...tokens]
    : [...tokens, token];

/**
 * What Add still offers: the sources, the collections and the visible channels that are not tokens yet,
 * in the order given, and the channels' groups that are neither picked nor left out, by name.
 */
export const freeTokens = <
  C extends {
    readonly id: ChannelId;
    readonly hidden: boolean;
    readonly group?: string | undefined;
  },
  L extends { readonly id: CollectionId },
  S extends { readonly id: SourceId },
>(
  tokens: readonly AccessToken[],
  channels: readonly C[],
  collections: readonly L[],
  sources: readonly S[],
): {
  readonly channels: readonly C[];
  readonly collections: readonly L[];
  readonly sources: readonly S[];
  readonly groups: readonly string[];
} => {
  const taken = new Set(tokens.map(tokenKey));
  return {
    groups: [...new Set(channels.flatMap(({ group }) => (group === undefined ? [] : [group])))]
      .filter((id) => !taken.has(`group:${id}`) && !taken.has(`except:${id}`))
      .toSorted((a, b) => a.localeCompare(b)),
    sources: sources.filter((source) => !taken.has(tokenKey({ kind: "source", id: source.id }))),
    collections: collections.filter(
      (collection) => !taken.has(tokenKey({ kind: "collection", id: collection.id })),
    ),
    channels: channels.filter(
      (channel) => !channel.hidden && !taken.has(tokenKey({ kind: "channel", id: channel.id })),
    ),
  };
};

/** Removes a token. */
export const removeToken = (tokens: readonly AccessToken[], token: AccessToken): AccessToken[] =>
  tokens.filter((existing) => tokenKey(existing) !== tokenKey(token));

/** Names for ids, from the source, channel and collection lists. */
export interface AccessNames {
  readonly source: (id: SourceId) => string;
  readonly channel: (id: ChannelId) => string;
  readonly collection: (id: CollectionId) => string;
}

/** The token's name; a group's is its id. */
export const tokenName = (token: AccessToken, names: AccessNames): string => {
  switch (token.kind) {
    case "source":
      return names.source(token.id);
    case "channel":
      return names.channel(token.id);
    case "collection":
      return names.collection(token.id);
    case "group":
    case "except":
      return token.id;
  }
};

/** Someone's policy as their own profile's line tells it: without the groups they are kept from. */
export const ownAccess = ({ exceptGroups: _, ...access }: AccessPolicy): AccessPolicy => access;

/**
 * What a policy amounts to, for badges and one-line summaries: the names it is limited to (none
 * when unrestricted), the groups left out, whether it is limited to its own recordings, whether recording is allowed,
 * and the stream limit.
 */
export interface AccessSummary {
  readonly sees: readonly string[];
  readonly except: readonly string[];
  readonly ownRecordingsOnly: boolean;
  readonly mayRecord: boolean;
  readonly maxStreams: number | undefined;
}

/** Summarises a policy with names. */
export const summariseAccess = (access: AccessPolicy, names: AccessNames): AccessSummary => ({
  sees: [
    ...new Set(
      accessTokens(access)
        .filter((token) => token.kind !== "except")
        .map((token) => tokenName(token, names)),
    ),
  ],
  except: access.exceptGroups ?? [],
  ownRecordingsOnly: access.ownRecordingsOnly === true,
  mayRecord: access.mayRecord,
  maxStreams: access.maxStreams,
});

/**
 * Names for ids from the lists a screen already has. Only admins may list the sources, and one
 * may be gone: `unknown` is what to call those.
 */
export const accessNames = (
  channels: readonly { readonly id: ChannelId; readonly name: string }[],
  collections: readonly { readonly id: CollectionId; readonly name: string }[],
  sources: {
    readonly list: readonly { readonly id: SourceId; readonly name: string }[];
    readonly unknown: string;
  },
): AccessNames => ({
  source: (id) => sources.list.find((source) => source.id === id)?.name ?? sources.unknown,
  channel: (id) => channels.find((channel) => channel.id === id)?.name ?? id,
  collection: (id) => collections.find((collection) => collection.id === id)?.name ?? id,
});

/** What the PIN part of the profile form does on save. */
export type PinMode = "keep" | "set" | "remove";

/**
 * Sets (`pin`) or removes (`null`) a profile's PIN. Someone changing their own PIN sends the
 * current one when a PIN is set (a wrong one answers `InvalidCredentials`); admins may reset
 * anyone's without it. The API caps how long `currentPin` may be.
 */
export const PinChange = Schema.Struct({
  pin: Schema.NullOr(Pin),
  currentPin: Schema.optionalKey(Schema.String),
}).annotate({ identifier: "PinChange" });
export type PinChange = typeof PinChange.Type;

/**
 * The `PinChange` a save sends, or nothing when the PIN stays as it is. Someone changing their
 * own PIN sends the current one; admins resetting another profile's PIN do not.
 */
export const pinChange = (form: {
  readonly mode: PinMode;
  readonly pin: string;
  readonly currentPin: string;
  readonly needsCurrent: boolean;
}): PinChange | undefined => {
  if (form.mode === "keep") return undefined;
  const current = form.needsCurrent ? { currentPin: form.currentPin } : {};
  if (form.mode === "remove") return { pin: null, ...current };
  return isPin(form.pin) ? { pin: form.pin, ...current } : undefined;
};

/** Keeps only digits, at most `pinLength`, as people type a PIN. */
export const pinInput = (value: string): string => value.replace(/\D/gu, "").slice(0, pinLength);

/** What a switch needs from the person: nothing, the PIN, or the admin's password. */
export type SwitchLock = "none" | "pin" | "password";

/** The lock a profile shows before the server is asked (the server has the last word). */
export const expectedLock = (profile: Pick<Profile, "hasPin" | "role">): SwitchLock =>
  profile.hasPin ? "pin" : profile.role === "admin" ? "password" : "none";

/** Two letters for an avatar: "Jonas Weber" is "JW", "Mara" is "MA". */
export const avatarInitials = (name: string): string => {
  const words = name.trim().split(/\s+/u).filter(Boolean);
  const letters =
    words.length > 1
      ? `${words[0]?.[0] ?? ""}${words.at(-1)?.[0] ?? ""}`
      : (words[0] ?? "").slice(0, 2);
  return letters.toUpperCase();
};

/**
 * Whole days a pending invite stays valid from `now` (at least one), or nothing for an invite
 * valid until used. Both in epoch milliseconds.
 */
export const inviteDaysLeft = (expiresAt: number | undefined, now: number): number | undefined =>
  expiresAt === undefined ? undefined : Math.max(1, Math.ceil((expiresAt - now) / DAY));
