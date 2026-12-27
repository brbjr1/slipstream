import {
  channelsToRenumber,
  type GuideFrom,
  guideFromOf,
  keptAddresses,
  type LogoFrom,
  type NewChannels,
  partWithProblem,
  type PlaylistFrom,
  refreshChoices,
  refreshOf,
  type SourceDraft,
  sourceDraftProblems,
  sourceDraftOf,
  type SourceFormPart,
  type SourceFormType,
  sourceEdit,
  SourceId,
  sourceInput,
  usesPlaylistFile,
  usesSourceNumbers,
  type SourceView,
} from "@slipstream/domain";
import { useQuery } from "@tanstack/react-query";
import { type RefObject, useState } from "react";
import { useCreateSource, useTestSource, useUpdateSource } from "~/api/mutations.ts";
import { useApi, useQueries } from "~/api/hooks.ts";
import { m, refreshText } from "@slipstream/i18n";
import { Field, Segmented } from "~/ui/controls.tsx";
import { Icon } from "~/ui/icon.tsx";
import { CheckIcon } from "~/ui/icons.ts";
import { Button } from "~/ui/primitives/button.tsx";
import { Input } from "~/ui/primitives/input.tsx";
import { Select } from "~/ui/primitives/select.tsx";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/ui/primitives/tabs.tsx";
import { ResultNote } from "~/ui/result-note.tsx";
import { sourceErrors, sourceFailureText } from "./source-text.ts";
import { groupsQuery } from "./stream-picker/api.ts";

/** Stands in for the source of a form that adds one. */
const NO_SOURCE = SourceId.make("new");

/**
 * Add or edit a source (SPEC §8.7): an M3U playlist with its guide, or an HDHomeRun. "Test source" fetches both before anything is
 * saved, so a typo shows up here and not as a failed recording on Sunday. Addresses with
 * credentials are write-only: editing leaves them as stored unless something new is typed.
 */
export function SourceForm({
  source,
  formId,
  firstField,
  onDone,
}: {
  source: SourceView | undefined;
  formId: string;
  firstField?: RefObject<HTMLInputElement | null>;
  /** After a save; a new source comes with what was created. */
  onDone: (saved: { readonly name: string; readonly created?: SourceView }) => void;
}) {
  const [draft, setDraft] = useState<SourceDraft>(() => sourceDraftOf(source));
  const [touched, setTouched] = useState(false);
  const [part, setPart] = useState<SourceFormPart>("channels");
  const groups = useQuery({
    ...groupsQuery(useApi(), source?.id ?? NO_SOURCE),
    enabled: source !== undefined,
  });
  const test = useTestSource();
  const create = useCreateSource();
  const update = useUpdateSource();
  const device = draft.type === "HdHomeRun";
  const kept = keptAddresses(source, draft);
  const errors = sourceErrors(draft, kept);
  const guideFrom = guideFromOf(draft);
  const refresh = refreshOf(draft);
  const ownNumbers = usesSourceNumbers(draft);
  const newChannels = draft.newChannels ?? "leave";
  const newHint = {
    leave: m.source_new_leave_hint(),
    groups: m.source_new_groups_hint(),
    all: m.source_new_all_hint(),
  }[newChannels];
  const removeGone = draft.removeGone === true;
  const convert = draft.convert === true;
  const added = (groups.data ?? []).reduce((sum, group) => sum + group.added, 0);
  const moving = channelsToRenumber(source, draft, added);
  /** Shows the problems, with the part the first one is in. True when there are none. */
  const passes = () => {
    setTouched(true);
    const problem = partWithProblem(sourceDraftProblems(draft, kept));
    if (problem !== undefined) setPart(problem);
    return problem === undefined;
  };
  const shown = (error: string | undefined) => (touched ? error : undefined);
  const set = (patch: Partial<SourceDraft>) => {
    setDraft((before) => ({ ...before, ...patch }));
    test.reset();
  };
  const saveError = create.error ?? update.error;

  return (
    <form
      id={formId}
      noValidate
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!passes()) return;
        const name = draft.name.trim();
        if (source === undefined) {
          create.mutate(sourceInput(draft), { onSuccess: (created) => onDone({ name, created }) });
        } else {
          update.mutate(
            { id: source.id, update: sourceEdit(source, draft) },
            { onSuccess: () => onDone({ name }) },
          );
        }
      }}
    >
      <Tabs
        value={part}
        onValueChange={(next: SourceFormPart) => setPart(next)}
        className="min-h-[25rem] content-start"
      >
        <TabsList aria-label={m.settings_section_sources()}>
          <TabsTrigger value="channels">{m.source_part_channels()}</TabsTrigger>
          <TabsTrigger value="guide">{m.source_guide_from()}</TabsTrigger>
          <TabsTrigger value="options">{m.source_part_options()}</TabsTrigger>
        </TabsList>
        <TabsContent value="channels">
          <div className="grid gap-4">
            <Field
              reserve
              label={m.field_name()}
              htmlFor={`${formId}-name`}
              {...errorProp(shown(errors.name))}
            >
              <Input
                id={`${formId}-name`}
                ref={firstField}
                value={draft.name}
                autoComplete="off"
                aria-invalid={shown(errors.name) === undefined ? undefined : true}
                onChange={(event) => set({ name: event.target.value })}
              />
            </Field>
            <Field label={m.source_type()}>
              <Segmented<SourceFormType>
                label={m.source_type()}
                value={draft.type ?? "M3u"}
                onChange={(type) => set({ type })}
                segments={[
                  { value: "M3u", label: m.source_kind_m3u() },
                  { value: "HdHomeRun", label: m.source_kind_hdhomerun() },
                ]}
              />
            </Field>
            {device ? null : (
              <Field label={m.source_from()}>
                <Segmented<PlaylistFrom>
                  label={m.source_from()}
                  value={draft.playlistFrom ?? "url"}
                  onChange={(playlistFrom) => set({ playlistFrom })}
                  segments={[
                    { value: "url", label: m.source_from_address() },
                    { value: "file", label: m.source_from_file() },
                  ]}
                />
              </Field>
            )}
            {usesPlaylistFile(draft) ? (
              <FileField
                id={`${formId}-playlist-file`}
                label={m.source_playlist_file()}
                folder="playlists"
                value={draft.playlistFile ?? ""}
                error={shown(errors.playlistFile)}
                onChange={(playlistFile) => set({ playlistFile })}
              />
            ) : (
              <Field
                label={device ? m.source_device_url() : m.source_playlist_url()}
                reserve
                htmlFor={`${formId}-playlist`}
                {...hintProp(kept.playlist, device ? m.source_device_hint() : undefined)}
                {...errorProp(shown(errors.playlist))}
              >
                <Input
                  id={`${formId}-playlist`}
                  type="url"
                  inputMode="url"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={draft.playlist}
                  placeholder={device ? "" : m.source_playlist_placeholder()}
                  aria-invalid={shown(errors.playlist) === undefined ? undefined : true}
                  onChange={(event) => set({ playlist: event.target.value })}
                />
              </Field>
            )}
            <RefreshField
              id={`${formId}-refresh`}
              value={refresh.channels}
              never
              onChange={(minutes) => set({ refresh: minutes })}
              // A device's addresses never change; a playlist's may.
              hint={
                !device && (refresh.channels === 0 || refresh.channels >= 1440)
                  ? m.source_refresh_rare_hint()
                  : undefined
              }
            />
          </div>
        </TabsContent>
        <TabsContent value="guide">
          <div className="grid gap-4">
            <Field
              label={m.source_guide_from()}
              {...(guideFrom === "none" ? { hint: m.source_guide_none_hint() } : {})}
            >
              <Segmented<GuideFrom>
                label={m.source_guide_from()}
                value={guideFrom}
                onChange={(next) => set({ guideFrom: next })}
                segments={[
                  ...(device ? [{ value: "device" as const, label: m.source_guide_device() }] : []),
                  { value: "url", label: m.source_from_address() },
                  { value: "file", label: m.source_from_file() },
                  ...(device ? [] : [{ value: "none" as const, label: m.source_guide_none() }]),
                ]}
              />
            </Field>
            {guideFrom === "file" ? (
              <FileField
                id={`${formId}-guide-file`}
                label={m.source_guide_file()}
                folder="guides"
                value={draft.guideFile ?? ""}
                error={shown(errors.guideFile)}
                onChange={(guideFile) => set({ guideFile })}
              />
            ) : null}
            {guideFrom === "url" ? (
              <Field
                label={m.source_guide_url()}
                reserve
                htmlFor={`${formId}-guide`}
                {...hintProp(
                  kept.guide,
                  device ? m.source_guide_fill_hint() : m.source_guide_empty_hint(),
                )}
                {...errorProp(shown(errors.guide))}
              >
                <Input
                  id={`${formId}-guide`}
                  type="url"
                  inputMode="url"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={draft.guide}
                  placeholder={m.source_guide_placeholder()}
                  aria-invalid={shown(errors.guide) === undefined ? undefined : true}
                  onChange={(event) => set({ guide: event.target.value })}
                />
              </Field>
            ) : null}
            {guideFrom === "none" ? null : (
              <RefreshField
                id={`${formId}-guide-refresh`}
                value={refresh.guide}
                onChange={(guideRefresh) => set({ guideRefresh })}
              />
            )}
          </div>
        </TabsContent>
        <TabsContent value="options">
          <div className="grid gap-4">
            <Field
              label={m.source_numbers()}
              {...(ownNumbers ? { hint: m.source_own_numbers_hint() } : {})}
            >
              <Segmented<"assign" | "own">
                label={m.source_numbers()}
                value={ownNumbers ? "own" : "assign"}
                onChange={(numbers) => set({ useSourceNumbers: numbers === "own" })}
                segments={[
                  { value: "assign", label: m.source_numbers_assign() },
                  { value: "own", label: m.source_numbers_own() },
                ]}
              />
            </Field>
            {ownNumbers ? null : (
              <Field
                label={m.source_start_number()}
                htmlFor={`${formId}-start`}
                reserve
                hint={
                  moving > 0
                    ? m.source_start_moves({ count: moving })
                    : (draft.startNumber ?? "") === ""
                      ? m.source_start_hint()
                      : m.source_start_kept()
                }
                {...errorProp(shown(errors.startNumber))}
              >
                <Input
                  id={`${formId}-start`}
                  inputMode="numeric"
                  className="w-[8rem]"
                  value={draft.startNumber ?? ""}
                  aria-invalid={shown(errors.startNumber) === undefined ? undefined : true}
                  onChange={(event) => set({ startNumber: event.target.value })}
                />
              </Field>
            )}
            <Field label={m.source_logos()} hint={m.source_logos_hint()}>
              <Segmented<LogoFrom>
                label={m.source_logos()}
                value={draft.logoFrom ?? "playlist"}
                onChange={(logoFrom) => set({ logoFrom })}
                segments={[
                  { value: "playlist", label: m.source_logos_playlist() },
                  { value: "guide", label: m.source_logos_guide() },
                ]}
              />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <StreamLimitField
                id={`${formId}-limit`}
                value={draft.limit}
                onChange={(limit) => set({ limit })}
              />
              <Field label={m.source_kept()} htmlFor={`${formId}-kept`}>
                <Input
                  id={`${formId}-kept`}
                  type="number"
                  inputMode="numeric"
                  min={0}
                  value={draft.kept}
                  onChange={(event) => set({ kept: event.target.value })}
                />
              </Field>
            </div>
            <Field label={m.source_new()} hint={newHint}>
              <Segmented<NewChannels>
                label={m.source_new()}
                value={newChannels}
                onChange={(next) => set({ newChannels: next })}
                segments={[
                  { value: "leave", label: m.source_new_leave() },
                  { value: "groups", label: m.source_new_groups() },
                  { value: "all", label: m.source_new_all() },
                ]}
              />
            </Field>
            <Field
              label={m.source_gone()}
              hint={removeGone ? m.source_gone_remove_hint() : m.source_gone_keep_hint()}
            >
              <Segmented<"keep" | "remove">
                label={m.source_gone()}
                value={removeGone ? "remove" : "keep"}
                onChange={(next) => set({ removeGone: next === "remove" })}
                segments={[
                  { value: "keep", label: m.source_gone_keep() },
                  { value: "remove", label: m.source_gone_remove() },
                ]}
              />
            </Field>
            {removeGone ? (
              <Field label={m.source_gone_days()} htmlFor={`${formId}-gone-days`}>
                <Input
                  id={`${formId}-gone-days`}
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={365}
                  value={draft.goneDays ?? ""}
                  onChange={(event) => set({ goneDays: event.target.value })}
                />
              </Field>
            ) : null}
            <Field
              label={m.source_convert()}
              hint={convert ? m.source_convert_on_hint() : m.source_convert_off_hint()}
            >
              <Segmented<"keep" | "convert">
                label={m.source_convert()}
                value={convert ? "convert" : "keep"}
                onChange={(next) => set({ convert: next === "convert" })}
                segments={[
                  { value: "keep", label: m.source_convert_off() },
                  { value: "convert", label: m.source_convert_on() },
                ]}
              />
            </Field>
            {convert ? (
              <Field label={m.source_convert_days()} htmlFor={`${formId}-convert-days`}>
                <Input
                  id={`${formId}-convert-days`}
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={365}
                  value={draft.convertDays ?? ""}
                  onChange={(event) => set({ convertDays: event.target.value })}
                />
              </Field>
            ) : null}
          </div>
        </TabsContent>
      </Tabs>
      {source === undefined ? (
        <div className="grid gap-3">
          <SourceTestNote test={test} />
          <Button
            size="sm"
            icon={<Icon icon={CheckIcon} size={16} />}
            className="justify-self-start"
            busy={test.isPending}
            onClick={() => {
              if (passes()) test.mutate(sourceInput(draft));
            }}
          >
            {m.source_test()}
          </Button>
        </div>
      ) : null}
      {saveError === null ? null : (
        <ResultNote tone="error">{sourceFailureText(saveError)}</ResultNote>
      )}
    </form>
  );
}

/** How often a part is read again. */
function RefreshField({
  id,
  value,
  never = false,
  hint,
  onChange,
}: {
  id: string;
  value: number;
  /** Offer never, too. */
  never?: boolean;
  hint?: string | undefined;
  onChange: (minutes: number) => void;
}) {
  return (
    <Field label={m.source_refresh_every()} htmlFor={id} {...(hint === undefined ? {} : { hint })}>
      <Select
        id={id}
        aria-label={m.source_refresh_every()}
        value={String(value)}
        options={[...refreshChoices(value), ...(never ? [0] : [])].map((minutes) => ({
          value: String(minutes),
          label: refreshText(minutes),
        }))}
        onChange={(next) => onChange(Number(next))}
      />
    </Field>
  );
}

/** One of the files in the server's folder for them. */
function FileField({
  id,
  label,
  folder,
  value,
  error,
  onChange,
}: {
  id: string;
  label: string;
  folder: "playlists" | "guides";
  value: string;
  error: string | undefined;
  onChange: (file: string) => void;
}) {
  const files = useQuery(useQueries().sourceFiles());
  const listed = files.data?.[folder] ?? [];
  // A stored file stays an option when it is gone, so the field says what is set.
  const names = value === "" || listed.includes(value) ? listed : [value, ...listed];
  // Says where files go rather than asking to choose one of none.
  const empty =
    files.isSuccess && listed.length === 0 ? m.source_files_empty({ folder }) : undefined;
  return (
    <Field
      label={label}
      reserve
      htmlFor={id}
      {...(empty === undefined ? errorProp(error) : { hint: empty })}
    >
      <Select
        id={id}
        aria-label={label}
        value={value === "" ? null : value}
        placeholder={m.source_file_pick()}
        disabled={names.length === 0}
        options={names.map((name) => ({ value: name, label: name }))}
        onChange={onChange}
      />
    </Field>
  );
}

/** The hint of an address field: the stored one it keeps when left empty, else `hint`. */
const hintProp = (kept: string | undefined, hint: string | undefined) => {
  const text = kept === undefined ? hint : m.source_url_keep_hint({ url: kept });
  return text === undefined ? {} : { hint: text };
};

const errorProp = (error: string | undefined) => (error === undefined ? {} : { error });

/** How many streams the source allows at once; empty is no limit. */
export function StreamLimitField({
  id,
  value,
  onChange,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <Field label={m.source_max_streams()} htmlFor={id}>
      <Input
        id={id}
        type="number"
        inputMode="numeric"
        min={1}
        value={value}
        placeholder={m.source_unlimited()}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  );
}

/** What "Test source" found ("212 streams, …"), or why it failed. Nothing before a test. */
export function SourceTestNote({ test }: { test: ReturnType<typeof useTestSource> }) {
  if (test.isSuccess) {
    return (
      <ResultNote tone="ok">
        {m.source_test_result({
          streams: test.data.streams,
          programmes: test.data.programmes,
          unmapped: test.data.unmappedStreams,
        })}
      </ResultNote>
    );
  }
  return test.isError ? (
    <ResultNote tone="error">{sourceFailureText(test.error)}</ResultNote>
  ) : null;
}
