/**
 * Player logins through a real server: who may give a profile one, what the login opens, and what
 * ends it.
 */
import { eq } from "drizzle-orm";
import { Effect, Result } from "effect";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { startFakeSource, type RunningFakeSource } from "@slipstream/fake-source";
import type { User } from "@slipstream/domain";
import { seed } from "../../../scripts/dev-seed.ts";
import { parseProxies } from "../src/config.ts";
import { Auth, toUser } from "../src/auth/service.ts";
import { playerLogins, users } from "../src/db/schema.ts";
import { PlayerLogins } from "../src/player/service.ts";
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
