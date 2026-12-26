/**
 * Reads an HLS channel (`.m3u8`) and hands ffmpeg one continuous MPEG-TS stream of it: the best
 * picture size with its sound, joined across ad breaks (see `ts-join.ts`). Channels it can't
 * join (fragmented MP4, sample encryption, several sound tracks in one file) are left to ffmpeg.
 */
import { createDecipheriv } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { Effect, Stream } from "effect";
import type { InputOptions } from "./ffmpeg.ts";
import { readTracks, SLACK, type Take, tsJoiner } from "./ts-join.ts";

/** The largest playlist and the largest piece read; both are far above what channels send. */
const PLAYLIST_BYTES = 1_000_000;
const PIECE_BYTES = 100_000_000;
/** More redirects than this are a loop. */
const MAX_REDIRECTS = 5;
/** How long a channel may take to send its first pieces before ffmpeg tries instead. */
const OPENING_MS = 20_000;
/** How many pieces before the newest a channel starts with, as ffmpeg does. */
const START_PIECES = 3;

/** One piece of a media playlist. */
interface Piece {
  readonly sequence: number;
  readonly url: string;
  readonly seconds: number;
  /** Its timestamps don't follow the piece before. */
  readonly restarts: boolean;
  readonly key: { readonly url: string; readonly iv: Buffer | null } | null;
  /** When it was sent, in epoch milliseconds, if the playlist says so. */
  readonly sentAt: number | null;
}

/** A media playlist. */
export interface MediaPlaylist {
  readonly pieces: ReadonlyArray<Piece>;
  readonly ended: boolean;
  readonly targetSeconds: number;
}

const attribute = (line: string, name: string) => {
  const value = new RegExp(`[:,]${name}=("[^"]*"|[^,]*)`).exec(line)?.[1];
  return value?.replace(/^"|"$/g, "");
};

const linesOf = (playlist: string) => playlist.split("\n").map((line) => line.trim());

/** The picture sizes of a master playlist, in the order ffmpeg numbers its programmes. */
const variantsOf = (playlist: string) => {
  const variants: Array<{ bandwidth: number; audio: string | undefined; url: string }> = [];
  let info: string | null = null;
  for (const line of linesOf(playlist)) {
    if (line.startsWith("#EXT-X-STREAM-INF:")) info = line;
    else if (info !== null && line !== "" && !line.startsWith("#")) {
      const bandwidth = Number(attribute(info, "BANDWIDTH")) || 0;
      variants.push({ bandwidth, audio: attribute(info, "AUDIO"), url: line });
      info = null;
    }
  }
  return variants;
};

/** The position of the size with the highest bandwidth; null when there is no choice. */
export const bestVariant = (playlist: string): number | null => {
  const bandwidths = variantsOf(playlist).map((variant) => variant.bandwidth);
  return bandwidths.length < 2 ? null : bandwidths.indexOf(Math.max(...bandwidths));
};

/** The addresses to follow for a master playlist; a media playlist is followed itself. */
export const addressesOf = (
  playlist: string,
  url: string,
): { readonly main: string; readonly audio: string | null } => {
  const variants = variantsOf(playlist);
  const best = variants[bestVariant(playlist) ?? 0];
  if (best === undefined) return { main: url, audio: null };
  const sounds = linesOf(playlist).filter(
    (line) =>
      line.startsWith("#EXT-X-MEDIA:") &&
      attribute(line, "TYPE") === "AUDIO" &&
      attribute(line, "GROUP-ID") === best.audio,
  );
  // ponytail: the default sound track only; more would need one reader each.
  const sound = sounds.find((line) => attribute(line, "DEFAULT") === "YES") ?? sounds[0];
  const audio = sound === undefined ? undefined : attribute(sound, "URI");
  return {
    main: new URL(best.url, url).href,
    audio: audio === undefined ? null : new URL(audio, url).href,
  };
};

/** Reads a media playlist; null when its pieces are of a kind only ffmpeg can read. */
export const parseMediaPlaylist = (playlist: string, url: string): MediaPlaylist | null => {
  const pieces: Array<Piece> = [];
  let sequence = 0;
  let targetSeconds = 6;
  let ended = false;
  let seconds = 0;
  let restarts = false;
  let key: Piece["key"] = null;
  let sentAt: number | null = null;
  for (const line of linesOf(playlist)) {
    const value = line.slice(line.indexOf(":") + 1);
    if (line.startsWith("#EXT-X-MEDIA-SEQUENCE:")) {
      sequence = Number(value);
      if (!Number.isSafeInteger(sequence) || sequence < 0) return null;
    } else if (line.startsWith("#EXT-X-TARGETDURATION:")) {
      targetSeconds = Math.min(Math.max(Number(value) || 6, 1), 60);
    } else if (line.startsWith("#EXTINF:")) seconds = Number.parseFloat(value) || 0;
    else if (line.startsWith("#EXT-X-PROGRAM-DATE-TIME:")) sentAt = Date.parse(value) || null;
    else if (line === "#EXT-X-DISCONTINUITY") restarts = true;
    else if (line === "#EXT-X-ENDLIST") ended = true;
    else if (line.startsWith("#EXT-X-MAP") || line.startsWith("#EXT-X-BYTERANGE")) return null;
    else if (line.startsWith("#EXT-X-KEY:")) {
      const method = attribute(line, "METHOD");
      const keyUrl = attribute(line, "URI");
      const iv = attribute(line, "IV")?.replace(/^0x/i, "").padStart(32, "0");
      if (method === "NONE") key = null;
      else if (method !== "AES-128" || keyUrl === undefined) return null;
      else {
        key = {
          url: new URL(keyUrl, url).href,
          iv: iv === undefined ? null : Buffer.from(iv, "hex"),
        };
      }
    } else if (line !== "" && !line.startsWith("#")) {
      pieces.push({ sequence, url: new URL(line, url).href, seconds, restarts, key, sentAt });
      sequence += 1;
      restarts = false;
      if (sentAt !== null) sentAt += seconds * 1000;
    }
  }
  return { pieces, ended, targetSeconds };
};

/** An answer that asking again won't change. */
class Refused extends Error {}

/**
 * Fetches up to `limit` bytes. `head`: how the answer has to start. The source's headers may hold
 * credentials, so only the channel's own origin gets them, redirects included.
 */
const fetcher = (input: InputOptions, signal: AbortSignal) => {
  const { origin } = new URL(input.url);
  const agent = input.userAgent === undefined ? {} : { "user-agent": input.userAgent };
  const request = async (url: string) => {
    const timeout = AbortSignal.timeout(input.ioTimeoutMs ?? 15_000);
    let current = url;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const target = new URL(current);
      if (!/^https?:$/.test(target.protocol)) {
        throw new Error("the playlist names an address that isn't http");
      }
      const response = await fetch(target, {
        headers: target.origin === origin ? { ...input.headers, ...agent } : agent,
        redirect: "manual",
        signal: AbortSignal.any([signal, timeout]),
      });
      const location = response.headers.get("location");
      if (response.status < 300 || response.status > 399 || location === null) return response;
      await response.body?.cancel();
      current = new URL(location, target).href;
    }
    throw new Error("too many redirects");
  };
  return async (url: string, limit: number, head = "") => {
    const response = await request(url);
    if (!response.ok || response.body === null) {
      const problem = `HTTP error ${response.status}`;
      throw response.status >= 400 && response.status < 500
        ? new Refused(problem)
        : new Error(problem);
    }
    const chunks: Array<Uint8Array> = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > limit) throw new Error("the answer is too large");
      if (
        chunks.length === 0 &&
        !Buffer.from(chunk).toString("latin1").trimStart().startsWith(head)
      ) {
        throw new Refused("not a playlist");
      }
      chunks.push(chunk);
    }
    return { url: response.url, body: Buffer.concat(chunks) };
  };
};

type Fetch = ReturnType<typeof fetcher>;

/** Runs `attempt` up to three times, a second apart. */
const retried = async <A>(signal: AbortSignal, attempt: () => Promise<A>): Promise<A> => {
  for (let left = 2; ; left -= 1) {
    try {
      return await attempt();
    } catch (error) {
      if (left === 0 || signal.aborted) throw error;
      await sleep(1000, undefined, { signal });
    }
  }
};

/** A piece as it came, decrypted. */
interface Fetched {
  readonly data: Buffer;
  readonly seconds: number;
  readonly restarts: boolean;
}

/** Follows a media playlist from `start` on, piece by piece, until it ends. */
async function* follow(
  get: Fetch,
  signal: AbortSignal,
  url: string,
  first: MediaPlaylist,
  start: number,
): AsyncGenerator<Fetched> {
  let playlist = first;
  let next = start;
  let key = { url: "", bytes: Buffer.alloc(0) };
  while (true) {
    const fresh = playlist.pieces.filter((piece) => piece.sequence >= next);
    if (fresh[0] !== undefined && fresh[0].sequence > next) {
      throw new Error("fell behind the channel");
    }
    for (const piece of fresh) {
      next = piece.sequence + 1;
      let { body } = await retried(signal, () => get(piece.url, PIECE_BYTES));
      if (piece.key !== null) {
        const keyUrl = piece.key.url;
        if (key.url !== keyUrl) {
          key = { url: keyUrl, bytes: (await retried(signal, () => get(keyUrl, 1000))).body };
        }
        const counted = Buffer.alloc(16);
        counted.writeBigUInt64BE(BigInt(piece.sequence), 8);
        const cipher = createDecipheriv("aes-128-cbc", key.bytes, piece.key.iv ?? counted);
        body = Buffer.concat([cipher.update(body), cipher.final()]);
      }
      yield { data: body, seconds: piece.seconds, restarts: piece.restarts };
    }
    if (playlist.ended) return;
    if (fresh.length === 0) await sleep(playlist.targetSeconds * 250, undefined, { signal });
    const read = await retried(signal, () => get(url, PLAYLIST_BYTES, "#EXTM3U"));
    const parsed = parseMediaPlaylist(read.body.toString("utf8"), read.url);
    if (parsed === null) throw new Error("the channel's pieces changed to another kind");
    playlist = parsed;
  }
}

/** The sound piece sent together with `piece`. */
const partnerOf = (piece: Piece, playlist: MediaPlaylist): Piece | undefined => {
  const distance = (other: Piece) =>
    piece.sentAt === null || other.sentAt === null
      ? Math.abs(other.sequence - piece.sequence)
      : Math.abs(other.sentAt - piece.sentAt);
  return playlist.pieces.toSorted((a, b) => distance(a) - distance(b))[0];
};

/** One playlist being read. */
interface Reader {
  readonly pieces: AsyncGenerator<Fetched>;
  readonly take: Take;
}

/** Joins the pieces of the playlists, always taking from the one that is behind. */
async function* join(
  readers: ReadonlyArray<Reader>,
  opening: ReadonlyArray<Fetched>,
  joiner: ReturnType<typeof tsJoiner>,
): AsyncGenerator<Uint8Array> {
  const open = readers.map(({ pieces, take }, index) => ({
    pieces,
    waiting: opening[index],
    output: joiner.input(take),
  }));
  while (open.length > 0) {
    // The picture comes first when both are about as far: sound may be some frames longer.
    const reader = open.reduce((a, b) => (b.output.at < a.output.at - SLACK ? b : a));
    let piece = reader.waiting;
    reader.waiting = undefined;
    if (piece === undefined) {
      const next = await reader.pieces.next();
      if (next.done === true) {
        open.splice(open.indexOf(reader), 1);
        continue;
      }
      piece = next.value;
    }
    yield reader.output.add(piece.data, piece.seconds, piece.restarts);
  }
}

/** How to capture an input. */
export interface OpenedInput {
  /** The one ffmpeg programme to keep, when ffmpeg reads the address itself. */
  readonly program: number | null;
  /** The channel as one MPEG-TS stream; null when ffmpeg is to read the address itself. */
  readonly joined: Stream.Stream<Uint8Array, Error> | null;
  /** Why a playlist is left to ffmpeg though it should have been read here. */
  readonly problem?: string;
}

const LEFT_TO_FFMPEG: OpenedInput = { program: null, joined: null };

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

const open = async (input: InputOptions, signal: AbortSignal): Promise<OpenedInput> => {
  const get = fetcher(input, signal);
  const read = async (url: string) => {
    // One hiccup must not hand the whole run to ffmpeg, which stops at the first ad break.
    const answer = await retried(signal, async () => {
      try {
        return await get(url, PLAYLIST_BYTES, "#EXTM3U");
      } catch (error) {
        if (error instanceof Refused) return error;
        throw error;
      }
    });
    if (answer instanceof Refused) throw answer;
    return { url: answer.url, text: answer.body.toString("utf8") };
  };
  const top = await read(input.url);
  const byFfmpeg = { program: bestVariant(top.text), joined: null };
  try {
    const addresses = addressesOf(top.text, top.url);
    const main = addresses.main === top.url ? top : await read(addresses.main);
    const audio = addresses.audio === null ? null : await read(addresses.audio);
    const mainList = parseMediaPlaylist(main.text, main.url);
    const audioList = audio === null ? null : parseMediaPlaylist(audio.text, audio.url);
    if (mainList === null || (audio !== null && audioList === null)) return byFfmpeg;
    const first = mainList.pieces.at(mainList.ended ? 0 : -START_PIECES) ?? mainList.pieces[0];
    if (first === undefined) return byFfmpeg;
    const readers: Array<Reader> = [
      {
        pieces: follow(get, signal, addresses.main, mainList, first.sequence),
        take: audio === null ? "both" : "video",
      },
    ];
    if (addresses.audio !== null && audioList !== null) {
      const partner = partnerOf(first, audioList);
      if (partner === undefined) return byFfmpeg;
      readers.push({
        pieces: follow(get, signal, addresses.audio, audioList, partner.sequence),
        take: "audio",
      });
    }
    const opening = await Promise.all(readers.map(({ pieces }) => pieces.next()));
    const pieces = opening.flatMap((piece) => (piece.done === true ? [] : [piece.value]));
    if (pieces.length < readers.length) return byFfmpeg;
    const tracks = pieces.map((piece) => readTracks(piece.data));
    const sounds = tracks.at(-1)!.audio;
    const video = tracks[0]!.video[0];
    if (sounds.length > 1 || (video === undefined && sounds.length === 0)) return byFfmpeg;
    const joiner = tsJoiner({
      ...(video === undefined ? {} : { video }),
      ...(sounds[0] === undefined ? {} : { audio: sounds[0] }),
    });
    return {
      program: null,
      joined: Stream.fromAsyncIterable(join(readers, pieces, joiner), (error) =>
        error instanceof Error ? error : new Error(String(error)),
      ),
    };
  } catch (error) {
    return { ...byFfmpeg, problem: messageOf(error) };
  }
};

/**
 * Looks at an input before a run. An `.m3u8` address is opened here; anything else, and an
 * address that doesn't answer, is left to ffmpeg, which reports what is wrong with it. `signal`
 * ends the reading.
 */
export const openInput = (input: InputOptions, signal: AbortSignal): Effect.Effect<OpenedInput> => {
  const hls =
    input.tuner !== true &&
    /^https?:/i.test(input.url) &&
    URL.canParse(input.url) &&
    new URL(input.url).pathname.toLowerCase().endsWith(".m3u8");
  if (!hls) return Effect.succeed(LEFT_TO_FFMPEG);
  return Effect.promise(async () => {
    const reading = new AbortController();
    const late = setTimeout(() => reading.abort(), OPENING_MS);
    try {
      return await open(input, AbortSignal.any([signal, reading.signal]));
    } catch (error) {
      return { ...LEFT_TO_FFMPEG, problem: messageOf(error) };
    } finally {
      clearTimeout(late);
    }
  });
};
