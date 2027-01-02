import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { SlipstreamApi, type SourceStreams, type StreamUse } from "@slipstream/api";
import { type MockContext, notFound } from "./context.ts";

/**
 * The mock's `streams` group (SPEC §7.9): every source's stream budget and what uses it.
 * Running recordings and live viewers use their channel's source; `data.watching` starts empty.
 */
export const streamsGroup = (ctx: MockContext) => {
  const { data } = ctx;
  const list = (): readonly SourceStreams[] =>
    data.sources.map((source) => {
      const channels = new Set(
        data.streams.filter((stream) => stream.sourceId === source.id).map((s) => s.upstreamId),
      );
      const recording: StreamUse[] = data.recordings
        .filter((entry) => entry.state === "recording" && channels.has(entry.channelId))
        .map((entry) => ({
          _tag: "Recording",
          channelId: entry.channelId,
          recordingId: entry.id,
          since: entry.start,
        }));
      const watching = data.watching.filter((use) => channels.has(use.channelId));
      return {
        sourceId: source.id,
        name: source.name,
        counts: {
          ...(source.maxStreams === undefined ? {} : { maxStreams: source.maxStreams }),
          keptForRecordings: source.keptForRecordings ?? 0,
          recording: recording.length,
          watching: watching.length,
        },
        uses: [...recording, ...watching],
      };
    });
  return HttpApiBuilder.group(SlipstreamApi, "streams", (handlers) =>
    handlers
      .handle("list", () => Effect.sync(list))
      .handle("recordingViewers", () => Effect.sync(() => data.recordingViewers))
      .handle("keptReady", () => Effect.sync(() => data.keptReady))
      .handle("conversions", () => Effect.sync(() => data.conversions))
      .handle("stopWatching", ({ params }) =>
        Effect.suspend(() => {
          const index = data.watching.findIndex(
            (use) => use.playbackSessionId === params.playbackSessionId,
          );
          if (index === -1) return notFound("playbackSession", params.playbackSessionId);
          data.watching.splice(index, 1);
          return Effect.void;
        }),
      ),
  );
};
