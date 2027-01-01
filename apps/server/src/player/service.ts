/**
 * Player logins: a username and password that other players (TiviMate, VLC) watch a profile's
 * live TV with, one per profile, given by admins. Each is a device of its profile with a sign-in
 * of its own, so access, stream limits and "remove this device" work as for any other; the
 * sign-in's token is thrown away, so the login opens nothing but live TV.
 *
 * The password sits in the player's links, which admins copy again, so it is sealed, not hashed.
 */
import { and, eq, gt, ne } from "drizzle-orm";
import { Clock, Context, Effect, Layer, Schema, Semaphore } from "effect";
import {
  Conflict,
  Forbidden,
  InvalidCredentials,
  NotFound,
  type PlayerLogin,
} from "@slipstream/api";
import type { User } from "@slipstream/domain";
import { safeEqual, sha256 } from "../auth/crypto.ts";
import { RateLimiter } from "../auth/rate-limit.ts";
import { Auth, LOGIN_PER_CLIENT, requireAdmin, type RequestOrigin } from "../auth/service.ts";
import { Db } from "../db/client.ts";
import { playerLogins, sessions, users } from "../db/schema.ts";
import { SecretBox } from "../sources/secret-box.ts";

/** The profile behind a player login, and the sign-in it plays under. */
export interface SignedPlayer extends PlayerLogin {
  readonly user: User;
  readonly sessionId: string;
}

const makePlayerLogins = Effect.gen(function* () {
  const { read, write } = yield* Db;
  const auth = yield* Auth;
  const box = yield* SecretBox;
  const limiter = yield* RateLimiter;
  /** One change at a time: a login is checked, given and replaced in several steps. */
  const changing = yield* Semaphore.make(1);

  const openPassword = (sealed: string) =>
    Effect.map(box.open(sealed), Schema.decodeUnknownSync(Schema.String));

  /** The profile an admin manages the player login of. */
  const managed = (actor: User, userId: string) =>
    Effect.gen(function* () {
      yield* requireAdmin(actor);
      const [user] = yield* read
        .select()
        .from(users)
        .where(eq(users.id, userId))
        .pipe(Effect.orDie);
      if (user === undefined) return yield* new NotFound({ entity: "user", id: userId });
      return user;
    });

  /** A stored login whose sign-in still holds. */
  const stored = (by: { readonly userId: string } | { readonly username: string }) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const [row] = yield* read
        .select({ login: playerLogins })
        .from(playerLogins)
        .innerJoin(sessions, eq(sessions.id, playerLogins.sessionId))
        .where(
          and(
            "userId" in by
              ? eq(playerLogins.userId, by.userId)
              : eq(playerLogins.username, by.username),
            gt(sessions.expiresAt, now),
          ),
        )
        .pipe(Effect.orDie);
      return row?.login;
    });

  const get = (actor: User, userId: string) =>
    Effect.gen(function* () {
      yield* managed(actor, userId);
      const row = yield* stored({ userId });
      if (row === undefined) return null;
      return {
        username: row.username,
        password: yield* openPassword(row.sealedPassword),
      } satisfies PlayerLogin;
    });

  /** Removes the device a profile's player login plays as, and the login with it. */
  const revoke = (actor: User, userId: string) =>
    Effect.gen(function* () {
      const [row] = yield* read
        .select({ deviceId: playerLogins.deviceId })
        .from(playerLogins)
        .where(eq(playerLogins.userId, userId))
        .pipe(Effect.orDie);
      if (row !== undefined) yield* Effect.orDie(auth.revokeDevice(actor, row.deviceId));
    });

  /** Always a new device and sign-in, so a changed login ends what still plays with the old one. */
  const set = (actor: User, userId: string, input: PlayerLogin) =>
    Effect.gen(function* () {
      const user = yield* managed(actor, userId);
      if (user.kind !== "household") return yield* new Forbidden();
      const [taken] = yield* read
        .select({ userId: playerLogins.userId })
        .from(playerLogins)
        .where(and(eq(playerLogins.username, input.username), ne(playerLogins.userId, userId)))
        .pipe(Effect.orDie);
      if (taken !== undefined) return yield* new Conflict({ code: "usernameTaken" });
      yield* revoke(actor, userId);
      const signIn = yield* auth.issuePlayer(user, input.username);
      yield* write
        .insert(playerLogins)
        .values({
          userId,
          username: input.username,
          sealedPassword: box.seal(input.password),
          ...signIn,
          createdAt: yield* Clock.currentTimeMillis,
        })
        .pipe(Effect.orDie);
      return { username: input.username, password: input.password } satisfies PlayerLogin;
    }).pipe(changing.withPermits(1));

  const remove = (actor: User, userId: string) =>
    Effect.andThen(managed(actor, userId), revoke(actor, userId)).pipe(changing.withPermits(1));

  /**
   * Who a player's username and password are. Wrong ones count against `client`, its address,
   * apart from sign-ins: a player that keeps asking with an old password locks no one out of
   * Slipstream.
   */
  const check = (username: string, password: string, client: string, origin: RequestOrigin) =>
    Effect.gen(function* () {
      const key = `player:client:${client}`;
      const row = yield* stored({ username });
      const expected = row === undefined ? "" : yield* openPassword(row.sealedPassword);
      // After the lookups: nothing waits between this and the count, so a burst of guesses can't
      // pass before the first wrong one is counted.
      yield* limiter.check(key, LOGIN_PER_CLIENT);
      const right = safeEqual(sha256(password), sha256(expected));
      if (row === undefined || !right) {
        yield* limiter.hit(key, LOGIN_PER_CLIENT);
        return yield* new InvalidCredentials();
      }
      const user = yield* auth.touchSignIn(row.sessionId, origin);
      if (user === undefined) return yield* new InvalidCredentials();
      return { user, sessionId: row.sessionId, username, password } satisfies SignedPlayer;
    });

  return { get, set, remove, check };
});

/** The logins other players use. */
export class PlayerLogins extends Context.Service<
  PlayerLogins,
  Effect.Success<typeof makePlayerLogins>
>()("@slipstream/server/PlayerLogins") {
  static readonly layer = Layer.effect(PlayerLogins, makePlayerLogins);
}
