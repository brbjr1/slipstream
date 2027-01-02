import { useQuery } from "@tanstack/react-query";
import { epochMs, type Instant } from "@slipstream/domain";
import { conversionText, encoderText, formatters, m } from "@slipstream/i18n";
import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { useQueries } from "~/api/hooks.ts";
import { problemOf } from "~/api/errors.ts";
import { problemTitle } from "~/api/problem-title.ts";
import { useStopWatching } from "~/modules/watch/streams.ts";
import { announce } from "~/ui/announce-store.ts";
import { focusAfterRender } from "~/ui/focus-after-render.ts";
import { Button } from "~/ui/primitives/button.tsx";
import { LoadingScope, Sk } from "~/ui/skeleton.tsx";
import { toast } from "~/ui/toast-manager.ts";
import { ListPanel, ListRow, SettingsSection } from "./parts.tsx";
import { sinceLine, sourceBlocks, type StreamRow } from "./right-now.ts";
import { SectionProblem } from "./section-problem.tsx";

const refetchInterval = 5_000;

const since = (instant: Instant): string => sinceLine(instant, Date.now());

/** "Kim · Kitchen Shield · since 20:10"; a browser has no device name. */
const viewerLine = (name: string, device: string | undefined, start: Instant): string =>
  [name, ...(device === undefined ? [] : [device]), since(start)].join(" · ");

/** Someone on a stream, with Stop and its question in place, like Revoke of a device. */
function ViewerLine({
  channel,
  name,
  line,
  question,
  note,
  busy,
  onStop,
  page,
}: {
  channel: string;
  name: string;
  line: string;
  question: string;
  note: string | undefined;
  busy: boolean;
  onStop: () => void;
  page: RefObject<HTMLElement | null>;
}) {
  const [confirming, setConfirming] = useState(false);
  const stopRef = useRef<HTMLButtonElement | null>(null);
  // The line goes with its viewer: focus that was on its question stays on the page.
  const asking = useRef(false);
  useEffect(() => {
    asking.current = confirming;
  }, [confirming]);
  useEffect(
    () => () => {
      if (asking.current) focusAfterRender(page);
    },
    [page],
  );
  return (
    <UseLine line={confirming ? question : line} note={confirming ? undefined : note}>
      {confirming ? (
        <span key="confirm" className="flex gap-2">
          <Button size="sm" variant="danger" autoFocus busy={busy} onClick={onStop}>
            {m.now_stop()}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setConfirming(false);
              focusAfterRender(stopRef);
            }}
          >
            {m.action_cancel()}
          </Button>
        </span>
      ) : (
        <Button
          key="stop"
          ref={stopRef}
          size="sm"
          variant="ghost"
          aria-label={m.now_stop_named({ channel, name })}
          onClick={() => setConfirming(true)}
        >
          {m.now_stop()}
        </Button>
      )}
    </UseLine>
  );
}

/** Who or what uses a stream; `note`, on a line of its own, says what is converted for it. */
function UseLine({
  line,
  note,
  children,
}: {
  line: string;
  note?: string | undefined;
  children?: ReactNode;
}) {
  return (
    <div className="flex min-h-8 items-center justify-end gap-3 max-sm:justify-between">
      <span className="min-w-0 text-meta text-fg-2 [overflow-wrap:anywhere] sm:text-right">
        <Sk>{line}</Sk>
        {note === undefined ? null : <span className="block">{note}</span>}
      </span>
      {children === undefined ? null : <span className="shrink-0">{children}</span>}
    </div>
  );
}

/** How well a stream runs; empty before its first numbers. */
const healthLine = (row: StreamRow): string =>
  [
    ...(row.bitrateKbps === undefined ? [] : [formatters().bitrate(row.bitrateKbps * 1000)]),
    ...(row.reconnects === undefined ? [] : [m.now_reconnects({ count: row.reconnects })]),
  ].join(" · ");

/**
 * Settings › Right now: per source which streams run, for whom and how well, then who plays a
 * recording, and what the server converts for them. Nothing of it is kept; it reads again every
 * 5 seconds, only while it is open. `children` end the page: they wait until its length is known,
 * or they would move.
 */
export function RightNowSection({ children }: { children?: ReactNode }) {
  const queries = useQueries();
  const streams = useQuery({ ...queries.streams(), refetchInterval });
  const captures = useQuery({ ...queries.activeCaptures(), refetchInterval });
  const viewers = useQuery({ ...queries.recordingViewers(), refetchInterval });
  const keptReady = useQuery({ ...queries.keptReady(), refetchInterval });
  const conversions = useQuery({ ...queries.conversions(), refetchInterval });
  const sources = useQuery(queries.sources());
  const channels = useQuery(queries.channels());
  const recordings = useQuery(queries.recordings());
  const profiles = useQuery(queries.profiles());
  const guests = useQuery(queries.guests());
  // Here and not in the line, which is gone once its viewer is.
  const stop = useStopWatching();
  const pageRef = useRef<HTMLDivElement | null>(null);

  const failed = [streams, viewers].find((read) => read.isError && read.data === undefined);
  if (failed !== undefined) return <SectionProblem error={failed.error} />;

  // No row before every answer is there, or what exists would be called deleted. A list of names
  // that can't be read is an answer: its names are missing, the streams are not.
  // `isFetched` and not `isPending`, which a list that failed is again each time it is asked.
  const others = [
    captures,
    keptReady,
    conversions,
    sources,
    channels,
    recordings,
    profiles,
    guests,
  ];
  if (streams.isPending || viewers.isPending || others.some((read) => !read.isFetched)) {
    return (
      <LoadingScope loading>
        <ListPanel>
          <QuietRow>{""}</QuietRow>
        </ListPanel>
      </LoadingScope>
    );
  }

  const people = [...(profiles.data ?? []), ...(guests.data ?? [])];
  const nameOf = (id: string) =>
    people.find((person) => person.id === id)?.displayName ?? m.now_someone();
  const conversionOf = (sessionId: string) => {
    const known = conversions.data?.streams.find((one) => one.playbackSessionId === sessionId);
    return known === undefined ? undefined : conversionText(known);
  };
  const shrinking = conversions.data?.shrinking;
  const off = new Set(
    (sources.data ?? []).filter((source) => !source.enabled).map((source) => source.id),
  );
  const blocks = sourceBlocks({
    streams: streams.data ?? [],
    captures: captures.data ?? [],
    keptReady: keptReady.data ?? [],
    channels: channels.data ?? [],
    profiles: people,
    recordings: recordings.data ?? [],
  }).filter((block) => block.used > 0 || block.rows.length > 0 || !off.has(block.id));

  return (
    <LoadingScope loading={false}>
      <div ref={pageRef} tabIndex={-1} className="outline-none">
        {blocks.map((block) => (
          <SettingsSection
            key={block.id}
            id={`now-${block.id}`}
            title={block.name}
            action={
              <span className="text-meta text-fg-2 tabular-nums">
                {block.max === undefined
                  ? m.now_used({ used: block.used })
                  : m.now_used_of({ used: block.used, max: block.max })}
              </span>
            }
          >
            <ListPanel>
              {block.rows.map((row) => {
                const channel = row.channel ?? m.now_deleted_channel();
                return (
                  <ListRow
                    key={row.channelId}
                    stackOnPhone
                    title={<Sk>{channel}</Sk>}
                    sub={<Sk>{healthLine(row)}</Sk>}
                    end={
                      <div className="grid gap-1 max-sm:w-full">
                        {row.recordings.map((recording) => (
                          <UseLine
                            key={recording.id}
                            line={`${m.now_recording({ title: recording.title ?? m.now_deleted_recording() })} · ${since(recording.since)}`}
                          />
                        ))}
                        {row.recordings.length + row.viewers.length === 0 ? (
                          <UseLine line={m.now_kept_ready()} />
                        ) : null}
                        {row.viewers.map((viewer) => {
                          const name = viewer.name ?? m.now_someone();
                          return (
                            <ViewerLine
                              key={viewer.sessionId}
                              channel={channel}
                              name={name}
                              line={
                                viewer.paused === undefined
                                  ? viewerLine(name, viewer.device, viewer.since)
                                  : `${name} · ${m.now_paused({
                                      title: viewer.paused.title,
                                      until: new Date(epochMs(viewer.paused.until)),
                                    })}`
                              }
                              question={
                                viewer.paused === undefined
                                  ? m.now_stop_question({ channel, name })
                                  : m.now_paused_stop_question({
                                      title: viewer.paused.title ?? channel,
                                      name,
                                    })
                              }
                              note={conversionOf(viewer.sessionId)}
                              page={pageRef}
                              busy={stop.isPending && stop.variables === viewer.sessionId}
                              onStop={() =>
                                stop.mutate(viewer.sessionId, {
                                  onSettled: (_, error) => {
                                    // Someone who left in the meantime is what Stop was for.
                                    if (error === null || problemOf(error)._tag === "NotFound") {
                                      announce(m.now_stopped({ channel, name }));
                                    } else {
                                      toast({ title: problemTitle(error), type: "error" });
                                    }
                                  },
                                })
                              }
                            />
                          );
                        })}
                      </div>
                    }
                  />
                );
              })}
              {block.starting > 0 ? (
                <QuietRow>{m.now_starting({ count: block.starting })}</QuietRow>
              ) : null}
              {block.rows.length === 0 && block.starting === 0 ? (
                <QuietRow>{m.now_nothing()}</QuietRow>
              ) : null}
            </ListPanel>
          </SettingsSection>
        ))}
        <SettingsSection
          id="now-recordings"
          title={m.now_recordings_title()}
          action={<span className="text-meta text-fg-2">{m.now_recordings_note()}</span>}
        >
          <ListPanel>
            {(viewers.data ?? []).map((viewer) => (
              <ListRow
                key={`${viewer.userId}/${viewer.recordingId}`}
                stackOnPhone
                title={<Sk>{viewer.title}</Sk>}
                end={
                  <UseLine
                    line={viewerLine(nameOf(viewer.userId), viewer.deviceName, viewer.since)}
                    note={conversionOf(viewer.playbackSessionId)}
                  />
                }
              />
            ))}
            {(viewers.data ?? []).length === 0 ? <QuietRow>{m.now_nobody()}</QuietRow> : null}
          </ListPanel>
        </SettingsSection>
        {shrinking === undefined ? null : (
          <SettingsSection id="now-background" title={m.now_background()}>
            <ListPanel>
              <ListRow
                stackOnPhone
                title={
                  recordings.data?.find((one) => one.id === shrinking.recordingId)?.title ??
                  m.now_deleted_recording()
                }
                end={<UseLine line={`${m.now_shrinking()} · ${encoderText(shrinking.encoder)}`} />}
              />
            </ListPanel>
          </SettingsSection>
        )}
      </div>
      {children}
    </LoadingScope>
  );
}

function QuietRow({ children }: { children: string }) {
  return (
    <p className="px-4.5 py-3.5 text-meta text-fg-2">
      <Sk>{children}</Sk>
    </p>
  );
}
