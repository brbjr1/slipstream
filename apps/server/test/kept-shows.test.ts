/**
 * Kept shows: a show paused for long stays in the live cache past the rewind window, so its
 * profile can finish it later (Settings › Recording › Live TV › "Keep a paused show").
 */
import { DAY, HOUR } from "@slipstream/domain";
import { KeptStretches } from "@slipstream/recorder";
import { Context, Effect, Layer } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import { channels, users } from "../src/db/schema.ts";
import {
  deleteKept,
  keptById,
  type KeptRow,
  KeptStretchesLive,
  loadKept,
  putKept,
} from "../src/kept/store.ts";
import { Db } from "../src/db/client.ts";
import { startTestServer, type TestServer } from "./harness.ts";

const servers: TestServer[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
});

/** A server with two channels and two profiles, for the rows alone. */
const setUpRows = async () => {
  const server = await startTestServer();
  servers.push(server);
  await server.run(
    Effect.gen(function* () {
      yield* server.db.write
        .insert(channels)
        .values(["one", "two"].map((id) => ({ id, name: id, favourite: false, hidden: false })));
      yield* server.db.write.insert(users).values(
        ["lisa", "tom"].map((id) => ({
          id,
          username: id,
          displayName: id,
          role: "user" as const,
          passwordHash: "!",
          createdAt: 0,
        })),
      );
    }).pipe(Effect.orDie),
  );
  const now = Date.now();
  const row = (id: string, fields: Partial<KeptRow> = {}): KeptRow => ({
    id,
    userId: "lisa",
    channelId: "one",
    title: "Tatort",
    subtitle: null,
    fromMs: now - 30 * HOUR,
    toMs: now - 28 * HOUR,
    spotMs: now - 29 * HOUR,
    pausedAt: now - 29 * HOUR,
    keepUntil: now + DAY,
    ...fields,
  });
  const stretches = await server.run(
    Layer.build(KeptStretchesLive).pipe(
      Effect.map((context) => Context.get(context, KeptStretches)),
      Effect.provideService(Db, server.db),
      Effect.scoped,
    ),
  );
  return { server, now, row, stretches, ...server.db };
};

describe("the kept shows' rows", () => {
  it("holds one show per profile and channel, the newer pause", async () => {
    const { server, now, row, write, read } = await setUpRows();
    await server.run(putKept(write, row("a")));
    await server.run(putKept(write, row("b", { userId: "tom" })));
    await server.run(putKept(write, row("c", { channelId: "two", pausedAt: now })));
    await server.run(putKept(write, row("d", { spotMs: now - HOUR, title: null })));
    expect((await server.run(loadKept(read, "lisa"))).map((kept) => kept.id)).toEqual(["c", "d"]);
    expect(await server.run(keptById(read, "a"))).toBeUndefined();
    expect(await server.run(keptById(read, "d"))).toEqual(
      row("d", { spotMs: now - HOUR, title: null }),
    );
    await server.run(deleteKept(write, "d"));
    expect((await server.run(loadKept(read, "lisa"))).map((kept) => kept.id)).toEqual(["c"]);
    expect((await server.run(loadKept(read, "tom"))).map((kept) => kept.id)).toEqual(["b"]);
  });

  it("keeps their stretches until their days are over, then forgets them", async () => {
    const { server, now, row, stretches, write, read } = await setUpRows();
    await server.run(putKept(write, row("a")));
    await server.run(putKept(write, row("b", { userId: "tom", keepUntil: now + 7 * DAY })));
    const stretch = { channelId: "one", fromMs: now - 30 * HOUR, toMs: now - 28 * HOUR };
    expect(await server.run(stretches.ranges)).toEqual([stretch, stretch]);
    server.advance(DAY + HOUR);
    expect(await server.run(stretches.ranges)).toEqual([stretch]);
    expect(await server.run(keptById(read, "a"))).toBeUndefined();
  });

  it("lets go of the one paused longest ago", async () => {
    const { server, now, row, stretches, write, read } = await setUpRows();
    await server.run(putKept(write, row("new", { pausedAt: now })));
    await server.run(putKept(write, row("old", { userId: "tom" })));
    expect(await server.run(stretches.dropOldest)).toBe(true);
    expect(await server.run(keptById(read, "old"))).toBeUndefined();
    expect(await server.run(keptById(read, "new"))).toBeDefined();
    expect(await server.run(stretches.dropOldest)).toBe(true);
    expect(await server.run(stretches.dropOldest)).toBe(false);
  });
});
