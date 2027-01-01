/**
 * The addresses other players (TiviMate, VLC) use, as an Xtream panel has them: `/get.php` (M3U),
 * `/player_api.php` (channels and groups as JSON) and `/xmltv.php` (the guide). They sit outside
 * the JSON API because players know nothing else, and carry the profile's player login in the
 * address; live TV only. `/live/` is a channel as one endless stream (`player/stream.ts`). A proxy
 * in front lets these four through (docs/configuration.md).
 */
import { and, eq } from "drizzle-orm";
import { Clock, Effect, Layer, Stream } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import type { InvalidCredentials, RateLimited } from "@slipstream/api";
import { HOUR, localGroup, type User } from "@slipstream/domain";
import { m } from "@slipstream/i18n";
import { Channels } from "../channels/service.ts";
import { liveChannel } from "../channels/lineup.ts";
import { Db } from "../db/client.ts";
import { channels as channelRows } from "../db/schema.ts";
import { Guide } from "../guide/service.ts";
import { loadViewer } from "../household/viewer.ts";
import { Playback } from "../playback/service.ts";
import {
  m3u,
  type PlayerAccount,
  type PlayerChannel,
  streamIds,
  xmltvHead,
  xmltvProgramme,
  xmltvTail,
  xtream,
} from "../player/output.ts";
import { PlayerLogins, type SignedPlayer } from "../player/service.ts";
import { playerStream } from "../player/stream.ts";
import { clientAddress, requestOrigin } from "./authentication.ts";

/** How far back the guide reaches: what is on now may have begun long ago. */
const GUIDE_BACK_MILLIS = 6 * HOUR;

/** Every answer holds or depends on a password: no cache may keep it. */
const noStore = { "cache-control": "no-store" };

const text = (body: string, status: number, headers: Record<string, string> = {}) =>
  HttpServerResponse.text(body, { status, headers: { ...noStore, ...headers } });

const answer = (body: unknown, status = 200) =>
  HttpServerResponse.text(JSON.stringify(body), {
    status,
    contentType: "application/json",
    headers: noStore,
  });

/** What a refused login is told. */
const refused = (error: InvalidCredentials | RateLimited) =>
  Effect.succeed(
    error._tag === "RateLimited"
      ? text("Too many wrong logins", 429, { "retry-after": String(error.retryAfterSeconds) })
      : text("Wrong username or password", 401),
  );

const noChannel = text("No such channel", 404);

/** The group a player shows a channel in. */
const groupName = (group: string | undefined) =>
  group === localGroup ? m.player_group_local() : (group ?? m.player_group_other());

/** Registers `/get.php`, `/player_api.php`, `/xmltv.php` and `/live/<username>/<password>/<file>`. */
export const PlayerRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const router = yield* HttpRouter.HttpRouter;
    const { read } = yield* Db;
    const logins = yield* PlayerLogins;
    const channels = yield* Channels;
    const guide = yield* Guide;
    const playback = yield* Playback;

    const query = HttpServerRequest.HttpServerRequest.use((request) =>
      Effect.succeed(new URL(request.url, "http://localhost").searchParams),
    );

    /** The player the request's address signs in. */
    const signIn = (username: string, password: string) =>
      Effect.gen(function* () {
        return yield* logins.check(username, password, yield* clientAddress, yield* requestOrigin);
      });
    const signInByQuery = Effect.flatMap(query, (params) =>
      signIn(params.get("username") ?? "", params.get("password") ?? ""),
    );

    /** The address the player asked on, so its links lead back the same way. */
    const base = HttpServerRequest.HttpServerRequest.use((request) => {
      const address = `${request.protocol ?? "http"}://${request.headers["host"] ?? ""}`;
      return Effect.succeed(URL.canParse(address) ? new URL(address).origin : undefined);
    });

    /**
     * The visible channels `user` sees, in the guide's order. The numbers are worked out over
     * everyone's channels, so a channel has the same one for every profile.
     */
    const playerChannels = (user: User) =>
      Effect.gen(function* () {
        const ids = streamIds(
          yield* read
            .select({ id: channelRows.id, name: channelRows.name })
            .from(channelRows)
            .where(and(liveChannel, eq(channelRows.hidden, false)))
            .pipe(Effect.orDie),
        );
        return (yield* channels.list(user, false)).flatMap((channel): Array<PlayerChannel> => {
          const streamId = ids.get(channel.id);
          return streamId === undefined
            ? []
            : [
                {
                  channelId: channel.id,
                  streamId,
                  name: channel.name,
                  logoUrl: channel.logoUrl,
                  group: groupName(channel.group),
                },
              ];
        });
      });

    const accountOf = (player: SignedPlayer) =>
      Effect.gen(function* () {
        const viewer = yield* loadViewer(read, player.user);
        const watching = (yield* playback.liveSessions).filter(
          (session) => session.userId === player.user.id,
        );
        return {
          username: player.username,
          password: player.password,
          maxStreams: viewer.access.maxStreams ?? 0,
          watching: watching.length,
        } satisfies PlayerAccount;
      });

    const playlist = Effect.gen(function* () {
      const player = yield* signInByQuery;
      const type = (yield* query).get("type") ?? "";
      const address = yield* base;
      if (address === undefined || !["m3u", "m3u_plus"].includes(type)) {
        return text("type must be m3u or m3u_plus", 400);
      }
      const body = m3u(address, yield* accountOf(player), yield* playerChannels(player.user));
      return HttpServerResponse.text(body, {
        contentType: "application/x-mpegURL",
        headers: { ...noStore, "content-disposition": 'attachment; filename="playlist.m3u"' },
      });
    }).pipe(Effect.catchTags({ InvalidCredentials: refused, RateLimited: refused }));

    const playerApi = Effect.gen(function* () {
      const player = yield* signInByQuery;
      const address = yield* base;
      if (address === undefined) return text("Bad host", 400);
      return answer(
        xtream(
          (yield* query).get("action") ?? "",
          address,
          yield* accountOf(player),
          yield* playerChannels(player.user),
          new Date(yield* Clock.currentTimeMillis),
        ),
      );
    }).pipe(
      Effect.catchTags({
        InvalidCredentials: () =>
          Effect.succeed(answer({ user_info: { auth: 0, message: "Invalid credentials" } }, 401)),
        RateLimited: refused,
      }),
    );

    /** One channel at a time: two weeks of every channel never sit in memory together. */
    const xmltv = Effect.gen(function* () {
      const player = yield* signInByQuery;
      const list = yield* playerChannels(player.user);
      const from = (yield* Clock.currentTimeMillis) - GUIDE_BACK_MILLIS;
      const programmes = Stream.fromIterable(list).pipe(
        Stream.mapEffect((channel) =>
          Effect.map(guide.between(from, Number.MAX_SAFE_INTEGER, [channel.channelId]), (rows) =>
            rows.map((programme) => xmltvProgramme(channel.streamId, programme)).join(""),
          ),
        ),
      );
      return HttpServerResponse.stream(
        Stream.succeed(xmltvHead(list)).pipe(
          Stream.concat(programmes),
          Stream.concat(Stream.succeed(xmltvTail)),
          Stream.encodeText,
        ),
        { contentType: "application/xml", headers: noStore },
      );
    }).pipe(Effect.catchTags({ InvalidCredentials: refused, RateLimited: refused }));

    const live = Effect.gen(function* () {
      const { username = "", password = "", file = "" } = yield* HttpRouter.params;
      const player = yield* signIn(username, password);
      const number = /^(\d+)(?:\.[^.]*)?$/u.exec(file)?.[1];
      if (number === undefined) return text("Ask for <number>.ts", 400);
      const channel = (yield* playerChannels(player.user)).find(
        ({ streamId }) => streamId === Number(number),
      );
      if (channel === undefined) return noChannel;
      const stream = yield* playerStream(player, channel.channelId, yield* requestOrigin);
      return HttpServerResponse.stream(stream, {
        contentType: "video/mp2t",
        // A proxy that buffers would hold the picture back.
        headers: { ...noStore, "x-accel-buffering": "no" },
      });
    }).pipe(
      Effect.catchTags({
        InvalidCredentials: refused,
        RateLimited: refused,
        NotFound: () => Effect.succeed(noChannel),
        Forbidden: () => Effect.succeed(noChannel),
        StreamLimitReached: () => Effect.succeed(text("Every stream is in use", 429)),
        NoPicture: () => Effect.succeed(text("No picture yet", 503, { "retry-after": "1" })),
      }),
    );

    yield* router.addAll([
      HttpRouter.route("GET", "/live/:username/:password/:file", live),
      HttpRouter.route("GET", "/get.php", playlist),
      HttpRouter.route("GET", "/player_api.php", playerApi),
      HttpRouter.route("GET", "/xmltv.php", xmltv),
    ]);
  }),
);
