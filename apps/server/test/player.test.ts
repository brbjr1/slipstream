/**
 * Player logins through a real server: who may give a profile one, what the login opens, and what
 * ends it.
 */
import { get } from "node:http";
import { eq, inArray } from "drizzle-orm";
import { Effect, Result, Stream } from "effect";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { startFakeSource, type RunningFakeSource } from "@slipstream/fake-source";
import type { User } from "@slipstream/domain";
import { collectXmltv, parseXmltvStream } from "@slipstream/sources";
import { seed } from "../../../scripts/dev-seed.ts";
import { parseProxies } from "../src/config.ts";
import { Auth, toUser } from "../src/auth/service.ts";
import {
  channels as channelRows,
  channelStreams,
  playerLogins,
  sources,
  sourceStreams,
  users,
} from "../src/db/schema.ts";
import { playerNumber } from "../src/player/output.ts";
import { PlayerLogins } from "../src/player/service.ts";
import { compressiblePath, loggedPath } from "../src/server.ts";
import { Browser, startTestServer, type TestServer } from "./harness.ts";

const password = "correct horse battery staple";

let server: TestServer;
let fake: RunningFakeSource & { close(): Promise<void> };
let admin: Browser;
let adminUser: User;

beforeAll(async () => {
  [server, fake] = await Promise.all([
    startTestServer({ trustedProxies: parseProxies("127.0.0.1") }),
    startFakeSource(),
  ]);
  await seed({
    serverUrl: server.url,
    sourceUrl: fake.url,
    admin: { username: "admin", password },
  });
  admin = new Browser(server.url);
  await admin.request("POST", "/api/auth/login", { username: "admin", password });
  adminUser = await userNamed("admin");
});

afterAll(async () => {
  await Promise.all([server?.close(), fake?.close()]);
});

const userNamed = async (username: string) => {
  const [row] = await server.run(
    server.db.read.select().from(users).where(eq(users.username, username)).pipe(Effect.orDie),
  );
  return toUser(row!);
};

const profile = async (username: string, access: Record<string, unknown> = { mayRecord: true }) => {
  const created = await admin.request("POST", "/api/profiles", {
    displayName: username,
    avatarTone: "teal",
    login: { username, password: `${username} password 1` },
    access,
  });
  expect(created.status).toBe(200);
  return userNamed(username);
};

const logins = () => server.service(PlayerLogins);

/** What an effect fails with (its tag), or what it gives. */
const outcome = async <A, E extends { readonly _tag: string }>(effect: Effect.Effect<A, E>) => {
  const result = await server.run(Effect.result(effect));
  return Result.isFailure(result) ? result.failure._tag : result.success;
};

const check = (username: string, secret: string, client = "10.0.0.1") =>
  outcome(logins().check(username, secret, client, "home"));

describe("a player login", () => {
  it("is given by an admin, who can read it again", async () => {
    const ann = await profile("ann");
    expect(await outcome(logins().get(adminUser, ann.id))).toBeNull();
    const login = { username: "ann-tv", password: "secret1" };
    expect(await outcome(logins().set(adminUser, ann.id, login))).toEqual(login);
    expect(await outcome(logins().get(adminUser, ann.id))).toEqual(login);
    expect(await check("ann-tv", "secret1")).toMatchObject({ user: { id: ann.id }, ...login });
  });

  it("is for admins to give, see and take, and not for guests or nobody", async () => {
    const bob = await profile("bob");
    const login = { username: "bob-tv", password: "secret1" };
    expect(await outcome(logins().set(bob, bob.id, login))).toBe("Forbidden");
    expect(await outcome(logins().get(bob, bob.id))).toBe("Forbidden");
    expect(await outcome(logins().remove(bob, bob.id))).toBe("Forbidden");
    expect(await outcome(logins().set(adminUser, "nobody", login))).toBe("NotFound");
    await server.run(
      server.db.write
        .update(users)
        .set({ kind: "guest" })
        .where(eq(users.id, bob.id))
        .pipe(Effect.orDie),
    );
    expect(await outcome(logins().set(adminUser, bob.id, login))).toBe("Forbidden");
  });

  it("can't use a username another one has", async () => {
    const cid = await profile("cid");
    const dora = await profile("dora");
    await outcome(logins().set(adminUser, cid.id, { username: "tv", password: "secret1" }));
    expect(
      await outcome(logins().set(adminUser, dora.id, { username: "tv", password: "secret2" })),
    ).toBe("Conflict");
    // The same profile may keep its username with another password.
    expect(
      await outcome(logins().set(adminUser, cid.id, { username: "tv", password: "secret3" })),
    ).toMatchObject({ password: "secret3" });
  });

  it("makes an address wait after ten wrong tries, however they arrive", async () => {
    const eve = await profile("eve");
    await outcome(logins().set(adminUser, eve.id, { username: "eve-tv", password: "secret1" }));
    const tries = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        check(i % 2 === 0 ? "eve-tv" : "nobody", "wrong", "10.0.0.2"),
      ),
    );
    expect(tries.filter((result) => result === "InvalidCredentials")).toHaveLength(10);
    expect(tries.filter((result) => result === "RateLimited")).toHaveLength(2);
    expect(await check("eve-tv", "secret1", "10.0.0.2")).toBe("RateLimited");
    expect(await check("eve-tv", "secret1", "10.0.0.3")).toMatchObject({ user: { id: eve.id } });
  });

  it("ends when its device is removed", async () => {
    const finn = await profile("finn");
    await outcome(logins().set(adminUser, finn.id, { username: "finn-tv", password: "secret1" }));
    const auth = server.service(Auth);
    const devices = await server.run(auth.listDevices(finn));
    expect(devices).toMatchObject([{ name: "finn-tv", kind: "tv" }]);
    await server.run(auth.revokeDevice(adminUser, devices[0]!.id).pipe(Effect.orDie));
    expect(await check("finn-tv", "secret1", "10.0.0.4")).toBe("InvalidCredentials");
    expect(await outcome(logins().get(adminUser, finn.id))).toBeNull();
  });

  it("ends the old sign-in when it is changed or taken away", async () => {
    const gus = await profile("gus");
    const auth = server.service(Auth);
    const signIn = async (secret: string) => {
      await outcome(logins().set(adminUser, gus.id, { username: "gus-tv", password: secret }));
      const signed = await check("gus-tv", secret, "10.0.0.5");
      if (signed === null || typeof signed === "string") throw new Error(`refused: ${signed}`);
      expect(await server.run(auth.sessionUser(signed.sessionId))).toMatchObject({ id: gus.id });
      return signed.sessionId;
    };
    const first = await signIn("secret1");
    const second = await signIn("secret2");
    expect(await server.run(auth.sessionUser(first))).toBeUndefined();
    await outcome(logins().remove(adminUser, gus.id));
    expect(await server.run(auth.sessionUser(second))).toBeUndefined();
    expect(await check("gus-tv", "secret2", "10.0.0.5")).toBe("InvalidCredentials");
  });

  it("is sealed in the database", async () => {
    const rows = await server.run(server.db.read.select().from(playerLogins).pipe(Effect.orDie));
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.sealedPassword).toMatch(/^v1:/);
  });
});

describe("player logins over the API", () => {
  it("are set, read and taken away", async () => {
    const ida = await profile("ida");
    const path = `/api/profiles/${ida.id}/player`;
    const login = { username: "ida-tv", password: "secret1" };
    expect((await admin.request("GET", path)).json).toBeNull();
    const put = await admin.request("PUT", path, login);
    expect([put.status, put.json]).toEqual([200, login]);
    expect((await admin.request("GET", path)).json).toEqual(login);
    expect((await admin.request("DELETE", path)).status).toBe(204);
    expect((await admin.request("GET", path)).json).toBeNull();
  });

  it("are closed to everyone who isn't an admin", async () => {
    const joe = await profile("joe");
    const browser = new Browser(server.url);
    await browser.request("POST", "/api/auth/login", {
      username: "joe",
      password: "joe password 1",
    });
    expect((await browser.request("GET", `/api/profiles/${joe.id}/player`)).status).toBe(403);
  });

  it("take only what fits in an address, and never log what was sent", async () => {
    const kim = await profile("kim");
    const path = `/api/profiles/${kim.id}/player`;
    const written: Array<string> = [];
    const log = vi.spyOn(console, "log").mockImplementation((...line) => {
      written.push(line.join(" "));
    });
    for (const login of [
      { username: "a b", password: "hush-hush" },
      { username: "a/b", password: "hush-hush" },
      { username: "..", password: "hush-hush" },
      { username: "kim-tv", password: "hush/hush" },
      { username: "kim-tv", password: "five5" },
    ]) {
      expect((await admin.request("PUT", path, login)).status).toBe(400);
    }
    log.mockRestore();
    expect(written.join("\n")).not.toMatch(/hush|five5/u);
    expect((await admin.request("GET", path)).json).toBeNull();
  });
});

interface ListedStream {
  readonly num: number;
  readonly name: string;
  readonly stream_id: number;
  readonly category_id: string;
  readonly direct_source: string;
}

/** Gives a profile a player login with its own name and "secret1". */
const player = async (username: string, access?: Record<string, unknown>) => {
  const user = await profile(username, access);
  await outcome(logins().set(adminUser, user.id, { username, password: "secret1" }));
  return user;
};
const ask = (path: string, username: string, headers: Record<string, string> = {}) =>
  fetch(
    `${server.url}${path}${path.includes("?") ? "&" : "?"}username=${username}&password=secret1`,
    { headers: { "x-forwarded-for": "10.1.0.1", ...headers } },
  );

const streams = async (username: string) =>
  (await (
    await ask("/player_api.php?action=get_live_streams", username)
  ).json()) as Array<ListedStream>;

describe("what a player asks for", () => {
  const other = "other-source";
  let all: Array<{ id: string; name: string; hidden: boolean }>;
  const named = (name: string) => all.find((channel) => channel.name === name)!;

  beforeAll(async () => {
    all = (await admin.request("GET", "/api/channels")).json as typeof all;
    // A second source that carries one channel, in the group of antenna channels.
    await server.run(
      Effect.gen(function* () {
        const { read, write } = server.db;
        const [row] = yield* read.select().from(sources);
        yield* write.insert(sources).values({ ...row!, id: other, name: "Antenna" });
        const links = yield* read
          .select({ id: channelStreams.sourceStreamId })
          .from(channelStreams)
          .where(eq(channelStreams.channelId, named("Nachrichten 24").id));
        yield* write
          .update(sourceStreams)
          .set({ sourceId: other, group: "Local" })
          .where(
            inArray(
              sourceStreams.id,
              links.map((link) => link.id),
            ),
          );
        yield* write
          .update(channelRows)
          .set({ number: 2, subNumber: 1 })
          .where(eq(channelRows.id, named("Nachrichten 24").id));
        yield* write
          .update(channelRows)
          .set({ hidden: true })
          .where(eq(channelRows.id, named("Kino Klassik").id));
      }).pipe(Effect.orDie),
    );
  });

  it("lists only the profile's channels, in Slipstream's order", async () => {
    await player("lea", {
      sourceIds: [other],
      channelIds: [named("Doku Plus SD").id],
      mayRecord: false,
    });
    expect((await streams("lea")).map((stream) => stream.name)).toEqual(
      (await (await ask("/get.php?type=m3u_plus", "lea")).text())
        .split("\n")
        .filter((line) => line.startsWith("#EXTINF"))
        .map((line) => line.slice(line.lastIndexOf(",") + 1)),
    );
    expect((await streams("lea")).map((stream) => stream.name).toSorted()).toEqual([
      "Doku Plus SD",
      "Nachrichten 24",
    ]);
    await player("max");
    const order = (await admin.request("GET", "/api/channels")).json as typeof all;
    expect((await streams("max")).map((stream) => stream.name)).toEqual(
      order.map((channel) => channel.name),
    );
    expect((await streams("max")).map((stream) => stream.num)).toEqual(order.map((_, i) => i + 1));
  });

  it("leaves a hidden channel out, for admins' logins too", async () => {
    await outcome(
      logins().set(adminUser, adminUser.id, { username: "admin-tv", password: "secret1" }),
    );
    const names = (await streams("admin-tv")).map((stream) => stream.name);
    expect(names).toContain("Nachrichten 24");
    expect(names).not.toContain("Kino Klassik");
  });

  it("names the groups, antenna channels as Locals", async () => {
    await player("nia");
    const groups = (await (
      await ask("/player_api.php?action=get_live_categories", "nia")
    ).json()) as Array<{ category_id: string; category_name: string }>;
    const locals = groups.find((group) => group.category_name === "Locals");
    expect(locals?.category_id).toBe(String(playerNumber("Locals")));
    const list = await streams("nia");
    expect(list.find((stream) => stream.name === "Nachrichten 24")?.category_id).toBe(
      locals?.category_id,
    );
  });

  it("uses the address it was asked on", async () => {
    await player("ole");
    const playlist = await ask("/get.php?type=m3u_plus", "ole", {
      "x-forwarded-proto": "https",
      "x-forwarded-host": "tv.example",
    });
    expect(playlist.headers.get("content-type")).toContain("application/x-mpegURL");
    expect(playlist.headers.get("content-disposition")).toContain("playlist.m3u");
    expect(await playlist.text()).toContain("\nhttps://tv.example/live/ole/secret1/");
    expect((await streams("ole"))[0]?.direct_source).toContain(`${server.url}/live/ole/secret1/`);
    expect((await ask("/get.php?type=rss", "ole")).status).toBe(400);
  });

  it("gives the guide the same channels, with what is on", async () => {
    await player("pia");
    const answer = await ask("/xmltv.php", "pia", { "accept-encoding": "gzip" });
    // Weeks of guide, and no password in it.
    expect(answer.headers.get("content-encoding")).toBe("gzip");
    expect(answer.headers.get("content-type")).toContain("application/xml");
    const guide = await Effect.runPromise(
      collectXmltv(parseXmltvStream(Stream.make(await answer.text()))),
    );
    const list = await streams("pia");
    expect(guide.issues).toEqual([]);
    expect(guide.channels.map((channel) => channel.id)).toEqual(
      list.map((stream) => String(stream.stream_id)),
    );
    const news = list.find((stream) => stream.name === "Nachrichten 24");
    const now = Date.now();
    expect(
      guide.programmes.some(
        (row) => row.channel === String(news?.stream_id) && row.start <= now && row.stop! > now,
      ),
    ).toBe(true);
  });

  it("refuses a wrong login everywhere, says when to try again, and is never cached", async () => {
    await player("rob");
    const from = { headers: { "x-forwarded-for": "10.1.0.9" } };
    const wrong = "username=rob&password=nope12";
    for (const path of ["/get.php?type=m3u_plus&", "/xmltv.php?", "/player_api.php?"]) {
      const answer = await fetch(`${server.url}${path}${wrong}`, from);
      expect([path, answer.status]).toEqual([path, 401]);
      expect(answer.headers.get("cache-control")).toBe("no-store");
    }
    const api = await fetch(`${server.url}/player_api.php?${wrong}`, from);
    expect(await api.json()).toEqual({ user_info: { auth: 0, message: "Invalid credentials" } });
    for (let i = 0; i < 6; i++) await fetch(`${server.url}/xmltv.php?${wrong}`, from);
    const limited = await fetch(`${server.url}/xmltv.php?${wrong}`, from);
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    for (const path of ["/get.php?type=m3u_plus", "/xmltv.php", "/player_api.php"]) {
      const answer = await ask(path, "rob");
      expect([path, answer.status]).toEqual([path, 200]);
      expect(answer.headers.get("cache-control")).toBe("no-store");
    }
  });

  it("keeps its password out of the log, and compresses nothing with it", async () => {
    for (const path of [
      "/live/ann/secret/7.ts",
      "//live/ann/secret/7.ts",
      "/live/ann/secret",
      "/%6Cive/ann/secret/7.ts",
      "/movie/ann/secret/7.mp4",
      "/timeshift/ann/secret/60/2027-01-01:20-00/7.ts",
      "/ann/secret/7",
      "http://tv.example/live/ann/secret/7.ts",
      "/get.php?username=ann&password=secret",
    ]) {
      expect(loggedPath(path)).not.toContain("secret");
    }
    expect(loggedPath("/live/ann/secret/7.ts")).toBe("/live/*");
    expect(loggedPath("/guide")).toBe("/guide");
    for (const path of ["/api/channels/7", "/hls/live/channel/original.m3u8", "/assets/a.js"]) {
      expect(loggedPath(path)).toBe(path);
    }
    expect(compressiblePath("/player_api.php")).toBe(false);
    expect(compressiblePath("/get.php")).toBe(false);
    const written: Array<string> = [];
    const log = vi.spyOn(console, "log").mockImplementation((...line) => {
      written.push(line.join(" "));
    });
    const loud = await startTestServer({}, { logLevel: "All" });
    try {
      for (const path of [
        "/live/ann/hush-hush/7.ts",
        "//live/ann/hush-hush/7.ts",
        "/live/ann/hush-hush",
        "/get.php?username=ann&password=hush-hush",
        "/player_api.php?username=ann&password=hush-hush",
        "/movie/ann/hush-hush/7.mp4",
        "/ann/hush-hush/7",
        "/unknown.php?username=ann&password=hush-hush",
      ]) {
        // Not `fetch`, which tidies addresses.
        await new Promise<void>((resolve, reject) => {
          const { hostname, port } = new URL(loud.url);
          get({ hostname, port, path }, (response) => {
            response.resume().on("end", resolve);
          }).on("error", reject);
        });
      }
    } finally {
      await loud.close();
      log.mockRestore();
    }
    expect(written.join("\n")).toContain("GET /live/* 401");
    expect(written.join("\n")).not.toContain("hush-hush");
  });
});
