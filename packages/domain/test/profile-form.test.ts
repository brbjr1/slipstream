import { describe, expect, it } from "vitest";
import {
  accessFromTokens,
  accessNames,
  accessTokens,
  addToken,
  ChannelId,
  canPickChannel,
  canSeeChannel,
  canSeeRule,
  CollectionId,
  expectedLock,
  freeTokens,
  avatarInitials,
  inviteDaysLeft,
  isPin,
  isRestricted,
  ownAccess,
  pinChange,
  pinInput,
  pinLength,
  removeToken,
  SourceId,
  summariseAccess,
} from "../src/index.ts";

const f1 = ChannelId.make("sky-sport-f1");
const formel1 = CollectionId.make("formel-1");

describe("access", () => {
  const names = accessNames(
    [{ id: f1, name: "Sky Sport F1" }],
    [{ id: formel1, name: "Formel 1" }],
    { list: [], unknown: "" },
  );

  /** What a form without sources and groups says: none, never nothing. */
  const none = { sourceIds: [], groups: [], exceptGroups: [] };

  it("turns tokens into a policy with lists only for restricted halves", () => {
    const tokens = addToken([], { kind: "collection", id: formel1 });
    expect(accessFromTokens(tokens, { mayRecord: false, maxStreams: 1 })).toEqual({
      ...none,
      collectionIds: [formel1],
      mayRecord: false,
      maxStreams: 1,
    });
    expect(accessFromTokens([], { mayRecord: true })).toEqual({ ...none, mayRecord: true });
    expect(accessFromTokens([], { ownRecordingsOnly: true, mayRecord: true })).toEqual({
      ...none,
      ownRecordingsOnly: true,
      mayRecord: true,
    });
  });

  it("limits to sources, which add up with channels, and says so when none is picked", () => {
    const local = SourceId.make("local");
    const tokens = addToken([{ kind: "channel", id: f1 }], { kind: "source", id: local });
    const access = accessFromTokens(tokens, { mayRecord: true });
    expect(access).toEqual({ ...none, sourceIds: [local], channelIds: [f1], mayRecord: true });
    expect(accessTokens(access).map((token) => token.kind)).toEqual(["source", "channel"]);
    expect(isRestricted({ sourceIds: [local], mayRecord: true })).toBe(true);
    expect(isRestricted({ sourceIds: [], mayRecord: true })).toBe(false);
    expect(freeTokens(tokens, [], [], [{ id: local }]).sources).toEqual([]);
  });

  it("picks groups and leaves groups out", () => {
    const tokens = [
      { kind: "group", id: "Kids" },
      { kind: "except", id: "Adult" },
    ] as const;
    const access = accessFromTokens(tokens, { mayRecord: true });
    expect(access).toEqual({
      sourceIds: [],
      groups: ["Kids"],
      exceptGroups: ["Adult"],
      mayRecord: true,
    });
    expect(accessTokens(access)).toEqual(tokens);
    const summary = summariseAccess(access, names);
    expect(summary.sees).toEqual(["Kids"]);
    expect(summary.except).toEqual(["Adult"]);
  });

  it("offers each group of the lineup once, by name, until it is picked either way", () => {
    const channels = ["News", "Adult", undefined, "News", "Kids", "10s"].map((group, index) => ({
      id: ChannelId.make(`c${index}`),
      // A hidden channel's group can still be left out.
      hidden: group === "Adult",
      ...(group === undefined ? {} : { group }),
    }));
    expect(freeTokens([], channels, [], []).groups).toEqual(["10s", "Adult", "Kids", "News"]);
    const taken = [
      { kind: "group", id: "Kids" },
      { kind: "except", id: "Adult" },
    ] as const;
    expect(freeTokens(taken, channels, [], []).groups).toEqual(["10s", "News"]);
  });

  it("doesn't tell someone which groups they are kept from", () => {
    const access = { groups: ["Kids"], exceptGroups: ["Adult"], mayRecord: true };
    expect(ownAccess(access)).toEqual({ groups: ["Kids"], mayRecord: true });
    expect(isRestricted(ownAccess({ exceptGroups: ["Adult"], mayRecord: true }))).toBe(false);
  });

  it("names a source from the list, and one it can't name in words, once", () => {
    const sources = [{ id: SourceId.make("local"), name: "Local" }];
    const access = {
      sourceIds: ["local", "gone", "gone too"].map((id) => SourceId.make(id)),
      mayRecord: true,
    };
    const named = accessNames([], [], { list: sources, unknown: "Removed source" });
    expect(summariseAccess(access, named).sees).toEqual(["Local", "Removed source"]);
  });

  it("shows no channel for a source limit nobody has resolved", () => {
    const access = { sourceIds: [SourceId.make("local")], mayRecord: true };
    expect(canSeeChannel(access, f1)).toBe(false);
    expect(canSeeRule(access, { channelIds: [] })).toBe(false);
    expect(canPickChannel(access, f1)).toBe(true);
    expect(canPickChannel({ channelIds: [], mayRecord: true }, f1)).toBe(false);
  });

  it("does not add a token twice and removes it again", () => {
    const one = addToken([], { kind: "channel", id: f1 });
    expect(addToken(one, { kind: "channel", id: f1 })).toHaveLength(1);
    expect(removeToken(one, { kind: "channel", id: f1 })).toEqual([]);
  });

  it("offers what is not a token yet, never a hidden channel", () => {
    const hiddenId = ChannelId.make("hidden");
    const news = CollectionId.make("news");
    const free = freeTokens(
      [{ kind: "collection", id: formel1 }],
      [
        { id: f1, hidden: false },
        { id: hiddenId, hidden: true },
      ],
      [{ id: formel1 }, { id: news }],
      [],
    );
    expect(free.collections.map((collection) => collection.id)).toEqual([news]);
    expect(free.channels.map((channel) => channel.id)).toEqual([f1]);
  });

  it("names what a guest sees, collections first", () => {
    const access = { channelIds: [f1], collectionIds: [formel1], mayRecord: false };
    expect(accessTokens(access).map((token) => token.kind)).toEqual(["collection", "channel"]);
    expect(summariseAccess(access, names).sees).toEqual(["Formel 1", "Sky Sport F1"]);
  });
});

describe("PIN", () => {
  it("strips everything but digits while typing, up to a full PIN", () => {
    expect(isPin("1234")).toBe(true);
    expect(isPin("123")).toBe(false);
    expect(pinInput("12a3-45")).toBe("1234");
    expect(isPin(pinInput("12a3-45"))).toBe(true);
    expect(pinInput("98765432")).toHaveLength(pinLength);
  });

  it("sends the current PIN only when changing one's own", () => {
    expect(pinChange({ mode: "keep", pin: "", currentPin: "", needsCurrent: true })).toBe(
      undefined,
    );
    expect(pinChange({ mode: "set", pin: "4321", currentPin: "1234", needsCurrent: true })).toEqual(
      { pin: "4321", currentPin: "1234" },
    );
    expect(pinChange({ mode: "remove", pin: "", currentPin: "", needsCurrent: false })).toEqual({
      pin: null,
    });
  });

  it("expects a PIN, the admin's password, or nothing", () => {
    expect(expectedLock({ hasPin: true, role: "admin" })).toBe("pin");
    expect(expectedLock({ hasPin: false, role: "admin" })).toBe("password");
    expect(expectedLock({ hasPin: false, role: "user" })).toBe("none");
  });
});

describe("avatarInitials", () => {
  it("takes the first and last word, or the first two letters of one", () => {
    expect(avatarInitials("Jonas Weber")).toBe("JW");
    expect(avatarInitials("Mara")).toBe("MA");
    expect(avatarInitials("  ")).toBe("");
  });
});

describe("invite days left", () => {
  it("rounds up to whole days, at least one, and nothing for until used", () => {
    const now = 1_000_000;
    expect(inviteDaysLeft(now + 36 * 3_600_000, now)).toBe(2);
    expect(inviteDaysLeft(now + 60_000, now)).toBe(1);
    expect(inviteDaysLeft(undefined, now)).toBeUndefined();
  });
});
