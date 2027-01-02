/** Deleting a source through the real HTTP server: the channels only it carries go with it. */
import { eq } from "drizzle-orm";
import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startFakeSource, type RunningFakeSource } from "@slipstream/fake-source";
import { seed } from "../../../scripts/dev-seed.ts";
import {
  channels as channelRows,
  channelStreams,
  recordings,
  sourceStreams,
} from "../src/db/schema.ts";
import { Browser, startTestServer, type TestServer } from "./harness.ts";

const password = "correct horse battery staple";

interface Channel {
  readonly id: string;
  readonly name: string;
}

let server: TestServer;
let fake: RunningFakeSource & { close(): Promise<void> };
let admin: Browser;

beforeAll(async () => {
  [server, fake] = await Promise.all([startTestServer(), startFakeSource()]);
  await seed({
    serverUrl: server.url,
    sourceUrl: fake.url,
    admin: { username: "admin", password },
  });
  admin = new Browser(server.url);
  await admin.request("POST", "/api/auth/login", { username: "admin", password });
});

afterAll(async () => {
  await Promise.all([server?.close(), fake?.close()]);
});

const call = async <A>(method: string, path: string, body?: unknown): Promise<A> => {
  const result = await admin.request(method, path, body);
  expect(result.status, `${method} ${path}: ${result.text}`).toBeLessThan(300);
  return result.json as A;
};

const lineup = () => call<Array<Channel>>("GET", "/api/channels?includeHidden=true");

/** The recordings of a channel by id, as stored. */
const stored = (channelId: string) =>
  server.run(
    server.db.read
      .select({ id: recordings.id, state: recordings.state, ruleId: recordings.ruleId })
      .from(recordings)
      .where(eq(recordings.channelId, channelId))
      .pipe(Effect.orDie),
  );

describe("deleting a source", () => {
  it("takes its channels and what is scheduled on them, and says so beforehand", async () => {
    const [source] = await call<Array<{ id: string }>>("GET", "/api/sources");
    const channels = await lineup();
    const news = channels.find((channel) => channel.name === "Nachrichten 24")!;
    const [shared, hidden] = channels.filter((channel) => channel !== news) as [Channel, Channel];
    await call("PATCH", `/api/channels/${hidden.id}`, { hidden: true });
    // A channel without any stream belongs to no source.
    const bare = await call<Channel>("POST", "/api/channels", {
      name: "Bare",
      favourite: false,
      hidden: false,
    });

    const other = await call<{ id: string }>("POST", "/api/sources", {
      name: "Other",
      config: { _tag: "M3u", playlistUrl: "http://other.test/list.m3u" },
      refreshIntervalMinutes: 60,
      headers: {},
      guideCleanup: { removeDuplicates: true, rewrites: [] },
      enabled: false,
    });
    await server.run(
      Effect.gen(function* () {
        const [stream] = yield* server.db.read.select().from(sourceStreams).limit(1);
        yield* server.db.write
          .insert(sourceStreams)
          .values({ ...stream!, id: "copy", sourceId: other.id, upstreamId: "copy" });
        yield* server.db.write
          .insert(channelStreams)
          .values({ id: "link", channelId: shared.id, sourceStreamId: "copy", priority: 9 });
      }).pipe(Effect.orDie),
    );

    const later = Date.now() + 6 * 3_600_000;
    const manual = (channel: Channel) =>
      call<{ id: string }>("POST", "/api/recordings", {
        _tag: "Manual",
        channelId: channel.id,
        range: {
          start: new Date(later).toISOString(),
          end: new Date(later + 3_600_000).toISOString(),
        },
        title: "Late film",
      });
    const gone = await manual(news);
    const kept = await manual(shared);
    const from = new Date();
    const guide = await call<Array<{ channelId: string; title: string; start: string }>>(
      "GET",
      `/api/guide?from=${from.toISOString()}&to=${new Date(from.getTime() + 86_400_000).toISOString()}`,
    );
    for (const channel of [news, shared]) {
      const next = guide.find(
        (entry) =>
          entry.channelId === channel.id && Date.parse(entry.start) > from.getTime() + 3_600_000,
      )!;
      await call("POST", "/api/rules", {
        name: next.title,
        enabled: true,
        matcher: {
          channels: [channel.id],
          title: [{ _tag: "IsExactly", values: [next.title] }],
          categories: [],
          weekdays: [],
        },
        padding: { beforeMinutes: 0, afterMinutes: 0 },
        retention: { _tag: "KeepAll" },
        skipRepeats: false,
      });
    }
    // The shared channel stays, but its guide is this source's: its series have nothing to follow.
    const series = (await stored(shared.id)).filter((row) => row.ruleId !== null);
    expect(series.length).toBeGreaterThan(0);
    const planned = (await stored(news.id)).filter((row) => row.state === "scheduled");
    expect(planned.some((row) => row.ruleId !== null)).toBe(true);

    expect(await call("GET", `/api/sources/${source!.id}/remove/preview`)).toEqual({
      channels: channels.length - 1,
      scheduledRecordings: planned.length + series.length,
    });

    expect((await admin.request("DELETE", `/api/sources/${source!.id}`)).status).toBe(204);
    expect((await lineup()).map((channel) => channel.id).toSorted()).toEqual(
      [shared.id, bare.id].toSorted(),
    );
    const left = await stored(news.id);
    expect(left.filter((row) => row.state === "scheduled")).toEqual([]);
    expect(left.find((row) => row.id === gone.id)?.state).toBe("cancelled");
    expect((await stored(shared.id)).filter((row) => row.state === "scheduled")).toEqual([
      { id: kept.id, state: "scheduled", ruleId: null },
    ]);
    expect((await admin.request("DELETE", `/api/sources/${source!.id}`)).status).toBe(404);
  });

  it("takes the channels a refresh is adding at that moment", async () => {
    const [source] = await call<Array<{ id: string }>>("GET", "/api/sources");
    const adding = server.run(
      server.db.write
        .transaction((tx) =>
          Effect.gen(function* () {
            yield* tx
              .insert(channelRows)
              .values({ id: "new", name: "Just added", favourite: false, hidden: false });
            yield* tx.insert(sourceStreams).values({
              id: "new",
              sourceId: source!.id,
              upstreamId: "new",
              name: "Just added",
              url: "http://other.test/new.ts",
              lastSeenAt: 0,
            });
            yield* tx
              .insert(channelStreams)
              .values({ id: "new", channelId: "new", sourceStreamId: "new", priority: 0 });
            yield* Effect.sleep("1 second");
          }),
        )
        .pipe(Effect.orDie),
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    await call("DELETE", `/api/sources/${source!.id}`);
    await adding;
    expect((await lineup()).map((channel) => channel.name)).not.toContain("Just added");
  });

  it("is for admins", async () => {
    await call("POST", "/api/profiles", {
      displayName: "mia",
      avatarTone: "teal",
      login: { username: "mia", password: "mia password 1" },
      access: { mayRecord: true },
    });
    const mia = new Browser(server.url);
    await mia.request("POST", "/api/auth/login", { username: "mia", password: "mia password 1" });
    const path = "/api/sources/any";
    expect((await mia.request("GET", `${path}/remove/preview`)).status).toBe(403);
    expect((await mia.request("DELETE", path)).status).toBe(403);
  });
});
