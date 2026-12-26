/** ffmpeg binaries and the argument lists Slipstream runs them with. */
import { Context, Effect, Option } from "effect";

/** Which ffmpeg and ffprobe binaries to run. Defaults to the ones on PATH. */
export const FfmpegConfig = Context.Reference<{
  readonly ffmpeg: string;
  readonly ffprobe: string;
}>("@slipstream/recorder/FfmpegConfig", {
  defaultValue: () => ({ ffmpeg: "ffmpeg", ffprobe: "ffprobe" }),
});

/** How to reach an upstream stream. */
export interface InputOptions {
  readonly url: string;
  readonly userAgent?: string;
  /** Extra HTTP request headers, such as a referer or an auth token. */
  readonly headers?: Readonly<Record<string, string>>;
  /** Network read/write timeout; ffmpeg gives up on a silent socket after this. Default 15 s. */
  readonly ioTimeoutMs?: number;
  /**
   * The stream comes straight from a TV tuner: one MPEG-TS programme, sent in real time. ffmpeg
   * then stops looking for more programmes once it knows this one, instead of reading for 5 s.
   */
  readonly tuner?: boolean;
}

/**
 * The protocols an input with a URL scheme may open, nested opens included: HTTP(S) over TCP and
 * TLS, HLS playlists and AES-128 HLS keys (`crypto`). Upstream URLs come from provider
 * playlists, so anything else (`file:`, `concat:`, `subfile:`, `data:`, ...) is refused by ffmpeg
 * itself instead of reading local files. udp and rtp are left out: every supported source type
 * (M3U playlists) delivers over http(s), and the sources package drops other stream URLs.
 */
export const INPUT_PROTOCOLS = "http,https,tcp,tls,crypto,hls";

/** An input that names a protocol (`scheme:`) rather than a local path. */
const SCHEME = /^[a-z][a-z0-9+.-]+:/i;

/**
 * Input-side arguments shared by capture and probe, ending with `-i <url>`. Plain paths (the
 * self-check's test stream, files in tests) are read as they are.
 */
export const inputArgs = (input: InputOptions): Array<string> => {
  const args: Array<string> = [];
  if (SCHEME.test(input.url)) {
    args.push("-protocol_whitelist", INPUT_PROTOCOLS);
    args.push("-rw_timeout", String(Math.round((input.ioTimeoutMs ?? 15_000) * 1000)));
    if (input.userAgent) args.push("-user_agent", input.userAgent);
    const headers = Object.entries(input.headers ?? {});
    if (headers.length > 0) {
      args.push("-headers", headers.map(([name, value]) => `${name}: ${value}\r\n`).join(""));
    }
  }
  if (input.tuner === true) args.push("-scan_all_pmts", "0");
  args.push("-i", input.url);
  return args;
};

/** The largest answer read when looking for an HLS master playlist. */
const PLAYLIST_BYTES = 1_000_000;

/**
 * Which picture size of an HLS master playlist to take: the position of the one with the highest
 * bandwidth, which is the number ffmpeg gives its programme. Null when there is no choice.
 */
export const bestVariant = (playlist: string): number | null => {
  const bandwidths = [...playlist.matchAll(/^#EXT-X-STREAM-INF:(.*)$/gm)].map((match) =>
    Number(/(?:^|,)BANDWIDTH=(\d+)/.exec(match[1] ?? "")?.[1] ?? 0),
  );
  return bandwidths.length < 2 ? null : bandwidths.indexOf(Math.max(...bandwidths));
};

/**
 * Asks an HLS address (`.m3u8`) for its playlist and picks the best picture size. ffmpeg would
 * otherwise fetch and store every size at once. Null for other inputs and when the playlist
 * can't be read: ffmpeg then opens the address by itself and reports what is wrong.
 */
export const findBestVariant = (input: InputOptions): Effect.Effect<number | null> => {
  if (!/^https?:/i.test(input.url) || !URL.canParse(input.url)) return Effect.succeed(null);
  if (!new URL(input.url).pathname.toLowerCase().endsWith(".m3u8")) return Effect.succeed(null);
  return Effect.tryPromise(async (signal) => {
    const response = await fetch(input.url, {
      signal,
      headers: {
        ...input.headers,
        ...(input.userAgent === undefined ? {} : { "user-agent": input.userAgent }),
      },
    });
    let text = "";
    if (!response.ok || response.body === null) return null;
    for await (const part of response.body.pipeThrough(new TextDecoderStream())) {
      text += part;
      if (text.length > PLAYLIST_BYTES || !"#EXTM3U".startsWith(text.trimStart().slice(0, 7))) {
        return null;
      }
    }
    return bestVariant(text);
  }).pipe(
    Effect.timeoutOption(input.ioTimeoutMs ?? 15_000),
    Effect.map(Option.getOrNull),
    Effect.orElseSucceed(() => null),
  );
};

/** Where and how a capture run writes its segments. */
export interface SegmentOutput {
  /** The one ffmpeg programme to keep, of an input with several picture sizes. */
  readonly program?: number | null;
  /** Target segment length; ffmpeg cuts at the next keyframe after it. */
  readonly segmentSeconds: number;
  /** csv segment list, relative to the working directory. */
  readonly listFile: string;
  /** Segment file pattern with one `%0Nd`, relative to the working directory. */
  readonly segmentPattern: string;
}

/**
 * The full capture command line: stream copy of every video and audio track (of one programme
 * when the output names it) into MPEG-TS
 * segments, a csv segment list that grows by one line per finished segment, and `-progress`
 * reports on stdout.
 */
export const captureArgs = (input: InputOptions, output: SegmentOutput): Array<string> => [
  "-hide_banner",
  "-nostdin",
  "-loglevel",
  "level+info",
  "-nostats",
  "-progress",
  "pipe:1",
  "-stats_period",
  "5",
  "-fflags",
  "+genpts+discardcorrupt",
  ...inputArgs(input),
  "-map",
  output.program == null ? "0:v?" : `0:p:${output.program}:v?`,
  "-map",
  output.program == null ? "0:a?" : `0:p:${output.program}:a?`,
  "-c",
  "copy",
  "-f",
  "segment",
  "-segment_format",
  "mpegts",
  "-segment_time",
  String(output.segmentSeconds),
  "-segment_list",
  output.listFile,
  "-segment_list_type",
  "csv",
  "-segment_start_number",
  "0",
  output.segmentPattern,
];

/** Options for {@link testSourceArgs}. */
export interface TestSourceOptions {
  /** Seconds of media to generate; omit for an endless source. */
  readonly durationSeconds?: number;
  /** Pace output at real time, like a live channel. */
  readonly realtime?: boolean;
  /** Keyframe interval in seconds. Default 1. */
  readonly keyframeSeconds?: number;
}

/**
 * A lavfi test pattern (testsrc2 with a sine tone) encoded to MPEG-TS with encoders built into
 * every ffmpeg (mpeg2video, mp2). The caller appends the output (`-f mpegts <target>`).
 */
export const testSourceArgs = (options: TestSourceOptions = {}): Array<string> => {
  const fps = 25;
  const duration =
    options.durationSeconds === undefined ? [] : ["-t", String(options.durationSeconds)];
  return [
    "-hide_banner",
    "-nostdin",
    "-loglevel",
    "error",
    ...(options.realtime ? ["-re"] : []),
    "-f",
    "lavfi",
    "-i",
    `testsrc2=size=320x180:rate=${fps}`,
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:sample_rate=48000",
    ...duration,
    "-c:v",
    "mpeg2video",
    "-q:v",
    "8",
    "-g",
    String(Math.max(1, Math.round((options.keyframeSeconds ?? 1) * fps))),
    "-c:a",
    "mp2",
    "-b:a",
    "96k",
    "-f",
    "mpegts",
  ];
};
