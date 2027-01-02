import type { SourceCheck } from "@slipstream/api";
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
  sourceDraftOf,
  type SourceFormPart,
  type SourceFormType,
  sourceDraftProblems,
  sourceEdit,
  sourceInput,
  hasStreamsToPick,
  SourceId,
  type SourceView,
  usesPlaylistFile,
  usesSourceNumbers,
} from "@slipstream/domain";
import { m, refreshText, sourceProblemTexts } from "@slipstream/i18n";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { useRouter } from "expo-router";
import { useState } from "react";
import { Alert, KeyboardAvoidingView, Platform, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { sourceProblem } from "../../../api/failure.ts";
import { readProblem } from "../../../api/failure.ts";
import { ActionRow, Field, FormField, Panel } from "../../ui/settings.tsx";
import { AdminOnly, PageStatus } from "../../ui/PageStatus.tsx";
import { useApiQueries } from "../../../data/hooks.ts";
import { useSession } from "../../../session/session-context.ts";
import { useTheme } from "../../../theme/theme.ts";
import { FocusButton } from "../../../ui/FocusButton.tsx";
import { Segmented } from "../../../ui/Segmented.tsx";
import { useToast } from "../../../ui/toast.ts";
import { BackHeader } from "../../BackHeader.tsx";
import { sourceActions } from "./api.ts";
import { ResultNote } from "./parts.tsx";
import { FormSkeleton } from "./SourcesSkeletons.tsx";
import { useRefreshAfterChange } from "./use-sources.ts";
import { streamPickerHref, usePickerQueries } from "./use-stream-picker.ts";

/** Stands in for the source of a form that adds one. */
const NO_SOURCE = SourceId.make("new");

/** What the last test answered. */
type TestOutcome =
  | { readonly kind: "found"; readonly check: SourceCheck }
  | { readonly kind: "failed"; readonly text: string };

/** One of a few options, as rows with a tick at the chosen one. */
const Choice = <V extends string>({
  label,
  value,
  options,
  hint,
  error,
  onChange,
}: {
  readonly label: string;
  readonly value: V;
  readonly options: ReadonlyArray<readonly [V, string]>;
  readonly hint?: string | undefined;
  readonly error?: string | undefined;
  readonly onChange: (value: V) => void;
}) => (
  <Field label={label}>
    <Panel inset={false}>
      {options.map(([option, title]) => (
        <ActionRow
          key={option}
          icon="tv"
          title={title}
          trailing={option === value ? "check" : undefined}
          onPress={() => onChange(option)}
        />
      ))}
    </Panel>
    <Note text={error ?? hint} bad={error !== undefined} />
  </Field>
);

/** What a choice or switch means, or what is wrong with it, below it. */
const Note = ({
  text,
  bad = false,
}: {
  readonly text: string | undefined;
  readonly bad?: boolean;
}) => {
  const { colors, em, fonts } = useTheme();
  return text === undefined ? null : (
    <Text
      accessibilityRole={bad ? "alert" : undefined}
      style={{
        paddingTop: 0.4 * em,
        fontFamily: fonts.fUi,
        fontSize: 0.85 * em,
        color: bad ? colors.warnText : colors.fg3,
      }}
    >
      {text}
    </Text>
  );
};

/** How often a part is read again. */
const RefreshChoice = ({
  value,
  never = false,
  hint,
  onChange,
}: {
  readonly value: number;
  /** Offer never, too. */
  readonly never?: boolean;
  readonly hint?: string | undefined;
  readonly onChange: (minutes: number) => void;
}) => (
  <Choice
    label={m.source_refresh_every()}
    value={String(value)}
    options={[...refreshChoices(value), ...(never ? [0] : [])].map(
      (minutes) => [String(minutes), refreshText(minutes)] as const,
    )}
    hint={hint}
    onChange={(minutes) => onChange(Number(minutes))}
  />
);

/** One of the files in the server's folder for them. */
const FileChoice = ({
  label,
  folder,
  value,
  error,
  onChange,
}: {
  readonly label: string;
  readonly folder: "playlists" | "guides";
  readonly value: string;
  readonly error: string | undefined;
  readonly onChange: (file: string) => void;
}) => {
  const files = useQuery(usePickerQueries().files());
  const listed = files.data?.[folder] ?? [];
  // A stored file stays an option when it is gone, so the form says what is set.
  const names = value === "" || listed.includes(value) ? listed : [value, ...listed];
  // Says where files go rather than asking to choose one of none.
  const empty =
    files.isSuccess && listed.length === 0 ? m.source_files_empty({ folder }) : undefined;
  return (
    <Choice
      label={label}
      value={value}
      options={names.map((name) => [name, name] as const)}
      hint={empty}
      error={empty === undefined ? error : undefined}
      onChange={onChange}
    />
  );
};

/**
 * The form itself, as the web's, in three parts: where the channels come from, their guide, and
 * options (numbers, logos, streams at once and kept for recordings). Problems show once Save or Test was pressed. A new source can be tested
 * before it is saved; a stored one can be deleted (with a native confirm). Addresses with
 * credentials are write-only: they stay as stored unless something new is typed.
 */
const SourceFormBody = ({ source }: { readonly source: SourceView | undefined }) => {
  const { em } = useTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { runAction } = useSession();
  const toast = useToast();
  const refreshAfter = useRefreshAfterChange();
  const client = useQueryClient();
  const pickerQueries = usePickerQueries();
  const [draft, setDraft] = useState<SourceDraft>(() => sourceDraftOf(source));
  const [touched, setTouched] = useState(false);
  const [part, setPart] = useState<SourceFormPart>("channels");
  const groups = useQuery({
    ...pickerQueries.groups(source?.id ?? NO_SOURCE),
    enabled: source !== undefined,
  });
  const [busy, setBusy] = useState<"save" | "test" | "delete" | undefined>(undefined);
  const [test, setTest] = useState<TestOutcome | undefined>(undefined);
  const [saveError, setSaveError] = useState<string | undefined>(undefined);
  const device = draft.type === "HdHomeRun";
  const keeps = keptAddresses(source, draft);
  const problems = sourceDraftProblems(draft, keeps);
  const errors = sourceProblemTexts(problems);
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
    const problem = partWithProblem(problems);
    if (problem !== undefined) setPart(problem);
    return problem === undefined;
  };
  const shown = (error: string | undefined) => (touched ? error : undefined);
  const set = (patch: Partial<SourceDraft>) => {
    setDraft((before) => ({ ...before, ...patch }));
    setTest(undefined);
    setSaveError(undefined);
  };

  const done = (text: string) => {
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    toast({ text });
    router.back();
  };
  const save = () => {
    if (!passes() || busy !== undefined) return;
    setBusy("save");
    const name = draft.name.trim();
    // A new source is read at once: a small playlist's streams are channels by then, a big
    // one's wait in the picker.
    const readNew = async (id: SourceView["id"]) => {
      try {
        await runAction(sourceActions.refreshSource(id));
      } catch {
        await refreshAfter("sources");
        done(m.toast_saved_named({ name }));
        return;
      }
      await refreshAfter("sources");
      const found = await client.fetchQuery(pickerQueries.groups(id));
      const created = found.reduce((sum, group) => sum + group.added, 0);
      if (hasStreamsToPick(found)) {
        router.replace(streamPickerHref(id));
        return;
      }
      done(m.picker_done({ created, joined: 0 }));
    };
    const write =
      source === undefined
        ? runAction(sourceActions.createSource(sourceInput(draft))).then((created) =>
            readNew(created.id),
          )
        : runAction(sourceActions.updateSource(source.id, sourceEdit(source, draft)))
            .then(() => refreshAfter("sources"))
            .then(() => {
              done(m.toast_saved_named({ name }));
              // Another address or guide counts at once; a problem with it shows on the card.
              if (!source.enabled) return;
              void runAction(sourceActions.refreshSource(source.id))
                .catch(() => undefined)
                .then(() => refreshAfter("sources"));
            });
    write.catch((error: unknown) => {
      setSaveError(sourceProblem(error));
      setBusy(undefined);
    });
  };
  const runTest = () => {
    if (!passes() || busy !== undefined) return;
    setBusy("test");
    runAction(sourceActions.testSource(sourceInput(draft)))
      .then((check) => setTest({ kind: "found", check }))
      .catch((error: unknown) => setTest({ kind: "failed", text: sourceProblem(error) }))
      .finally(() => setBusy(undefined));
  };
  const remove = (stored: SourceView) => {
    setBusy("delete");
    void runAction(sourceActions.deleteSource(stored.id))
      .then(() => refreshAfter("sources"))
      .then(() => {
        toast({ text: m.toast_deleted_named({ name: stored.name }) });
        router.back();
      })
      .catch(() => {
        setBusy(undefined);
        toast({ text: m.state_not_saved() });
      });
  };
  const askDelete = (stored: SourceView) => {
    if (busy !== undefined) return;
    setBusy("delete");
    void runAction(sourceActions.deletePreview(stored.id))
      .then(({ channels, scheduledRecordings: recordings }) =>
        Alert.alert(
          m.source_delete_title({ name: stored.name }),
          m.source_delete_text({ channels, recordings }),
          [
            { text: m.action_cancel(), style: "cancel" },
            { text: m.action_delete(), style: "destructive", onPress: () => remove(stored) },
          ],
        ),
      )
      .catch((error: unknown) => toast({ text: sourceProblem(error) }))
      .finally(() => setBusy(undefined));
  };

  return (
    <>
      <BackHeader
        title={source === undefined ? m.source_add() : m.action_edit_named({ name: source.name })}
        action={
          <FocusButton
            label={source === undefined ? m.source_add() : m.action_save()}
            variant="primary"
            size={0.85}
            disabled={busy !== undefined}
            onPress={save}
          />
        }
      />
      <View style={{ paddingTop: 0.6 * em }}>
        <Segmented<SourceFormPart>
          label={m.settings_section_sources()}
          segments={[
            { value: "channels", label: m.source_part_channels() },
            { value: "guide", label: m.source_guide_from() },
            { value: "options", label: m.source_part_options() },
          ]}
          selected={part}
          onPick={setPart}
        />
      </View>
      <ScrollView
        // Each part starts at its top.
        key={part}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          padding: em,
          paddingBottom: insets.bottom + 2 * em,
          gap: 0.5 * em,
        }}
      >
        {part === "channels" ? (
          <>
            <FormField
              label={m.field_name()}
              value={draft.name}
              onChangeText={(name) => set({ name })}
              error={shown(errors.name)}
              autoFocus={source === undefined && draft.name === ""}
              returnKeyType="next"
            />
            <Choice<SourceFormType>
              label={m.source_type()}
              value={draft.type ?? "M3u"}
              options={[
                ["M3u", m.source_kind_m3u()],
                ["HdHomeRun", m.source_kind_hdhomerun()],
              ]}
              onChange={(type) => set({ type })}
            />
            {device ? null : (
              <Choice<PlaylistFrom>
                label={m.source_from()}
                value={draft.playlistFrom ?? "url"}
                options={[
                  ["url", m.source_from_address()],
                  ["file", m.source_from_file()],
                ]}
                onChange={(playlistFrom) => set({ playlistFrom })}
              />
            )}
            {usesPlaylistFile(draft) ? (
              <FileChoice
                label={m.source_playlist_file()}
                folder="playlists"
                value={draft.playlistFile ?? ""}
                error={shown(errors.playlistFile)}
                onChange={(playlistFile) => set({ playlistFile })}
              />
            ) : (
              <FormField
                label={device ? m.source_device_url() : m.source_playlist_url()}
                value={draft.playlist}
                onChangeText={(playlist) => set({ playlist })}
                keyboardType="url"
                placeholder={device ? "" : m.source_playlist_placeholder()}
                hint={
                  keeps.playlist === undefined
                    ? device
                      ? m.source_device_hint()
                      : undefined
                    : m.source_url_keep_hint({ url: keeps.playlist })
                }
                error={shown(errors.playlist)}
              />
            )}
            <RefreshChoice
              value={refresh.channels}
              never
              // A device's addresses never change; a playlist's may.
              hint={
                !device && (refresh.channels === 0 || refresh.channels >= 1440)
                  ? m.source_refresh_rare_hint()
                  : undefined
              }
              onChange={(minutes) => set({ refresh: minutes })}
            />
          </>
        ) : null}
        {part === "guide" ? (
          <>
            <Choice<GuideFrom>
              label={m.source_guide_from()}
              value={guideFrom}
              options={[
                ...(device ? [["device", m.source_guide_device()] as const] : []),
                ["url", m.source_from_address()],
                ["file", m.source_from_file()],
                ...(device ? [] : [["none", m.source_guide_none()] as const]),
              ]}
              hint={guideFrom === "none" ? m.source_guide_none_hint() : undefined}
              onChange={(next) => set({ guideFrom: next })}
            />
            {guideFrom === "file" ? (
              <FileChoice
                label={m.source_guide_file()}
                folder="guides"
                value={draft.guideFile ?? ""}
                error={shown(errors.guideFile)}
                onChange={(guideFile) => set({ guideFile })}
              />
            ) : null}
            {guideFrom === "url" ? (
              <FormField
                label={m.source_guide_url()}
                value={draft.guide}
                onChangeText={(guide) => set({ guide })}
                keyboardType="url"
                placeholder={m.source_guide_placeholder()}
                hint={
                  keeps.guide === undefined
                    ? device
                      ? m.source_guide_fill_hint()
                      : m.source_guide_empty_hint()
                    : m.source_url_keep_hint({ url: keeps.guide })
                }
                error={shown(errors.guide)}
              />
            ) : null}
            {guideFrom === "none" ? null : (
              <RefreshChoice
                value={refresh.guide}
                onChange={(guideRefresh) => set({ guideRefresh })}
              />
            )}
          </>
        ) : null}
        {part === "options" ? (
          <>
            <Choice<"assign" | "own">
              label={m.source_numbers()}
              value={ownNumbers ? "own" : "assign"}
              options={[
                ["assign", m.source_numbers_assign()],
                ["own", m.source_numbers_own()],
              ]}
              hint={ownNumbers ? m.source_own_numbers_hint() : undefined}
              onChange={(numbers) => set({ useSourceNumbers: numbers === "own" })}
            />
            {ownNumbers ? null : (
              <FormField
                label={m.source_start_number()}
                value={draft.startNumber ?? ""}
                onChangeText={(startNumber) => set({ startNumber })}
                keyboardType="number-pad"
                hint={
                  moving > 0
                    ? m.source_start_moves({ count: moving })
                    : (draft.startNumber ?? "") === ""
                      ? m.source_start_hint()
                      : m.source_start_kept()
                }
                error={shown(errors.startNumber)}
              />
            )}
            <Choice<LogoFrom>
              label={m.source_logos()}
              value={draft.logoFrom ?? "playlist"}
              options={[
                ["playlist", m.source_logos_playlist()],
                ["guide", m.source_logos_guide()],
              ]}
              hint={m.source_logos_hint()}
              onChange={(logoFrom) => set({ logoFrom })}
            />
            <View style={{ flexDirection: "row", gap: 0.8 * em }}>
              <View style={{ flex: 1 }}>
                <FormField
                  label={m.source_max_streams()}
                  value={draft.limit}
                  onChangeText={(limit) => set({ limit })}
                  keyboardType="number-pad"
                />
              </View>
              <View style={{ flex: 1 }}>
                <FormField
                  label={m.source_kept()}
                  value={draft.kept}
                  onChangeText={(kept) => set({ kept })}
                  keyboardType="number-pad"
                />
              </View>
            </View>
            <Choice<NewChannels>
              label={m.source_new()}
              value={newChannels}
              options={[
                ["leave", m.source_new_leave()],
                ["groups", m.source_new_groups()],
                ["all", m.source_new_all()],
              ]}
              hint={newHint}
              onChange={(next) => set({ newChannels: next })}
            />
            <Choice<"keep" | "remove">
              label={m.source_gone()}
              value={removeGone ? "remove" : "keep"}
              options={[
                ["keep", m.source_gone_keep()],
                ["remove", m.source_gone_remove()],
              ]}
              hint={removeGone ? m.source_gone_remove_hint() : m.source_gone_keep_hint()}
              onChange={(next) => set({ removeGone: next === "remove" })}
            />
            {removeGone ? (
              <FormField
                label={m.source_gone_days()}
                value={draft.goneDays ?? ""}
                onChangeText={(goneDays) => set({ goneDays })}
                keyboardType="number-pad"
              />
            ) : null}
            <Choice<"keep" | "convert">
              label={m.source_convert()}
              value={convert ? "convert" : "keep"}
              options={[
                ["keep", m.source_convert_off()],
                ["convert", m.source_convert_on()],
              ]}
              hint={convert ? m.source_convert_on_hint() : m.source_convert_off_hint()}
              onChange={(next) => set({ convert: next === "convert" })}
            />
            {convert ? (
              <FormField
                label={m.source_convert_days()}
                value={draft.convertDays ?? ""}
                onChangeText={(convertDays) => set({ convertDays })}
                keyboardType="number-pad"
              />
            ) : null}
          </>
        ) : null}
        {source === undefined ? (
          <View style={{ gap: 0.6 * em }}>
            {test === undefined ? null : test.kind === "found" ? (
              <ResultNote tone="ok">
                {m.source_test_result({
                  streams: test.check.streams,
                  programmes: test.check.programmes,
                  unmapped: test.check.unmappedStreams,
                })}
              </ResultNote>
            ) : (
              <ResultNote tone="error">{test.text}</ResultNote>
            )}
            <FocusButton
              label={m.source_test()}
              icon="check"
              size={0.9}
              disabled={busy !== undefined}
              onPress={runTest}
            />
          </View>
        ) : null}
        {saveError === undefined ? null : (
          <View style={{ paddingTop: 0.8 * em }}>
            <ResultNote tone="error">{saveError}</ResultNote>
          </View>
        )}
      </ScrollView>
      {source === undefined ? null : (
        <View style={{ paddingBottom: insets.bottom + em }}>
          <Panel>
            <ActionRow
              icon="delete"
              title={m.source_delete()}
              tone="danger"
              onPress={() => askDelete(source)}
            />
          </Panel>
        </View>
      )}
    </>
  );
};

/** Add a source (no `id`) or edit one, as a page inside the Settings tab (admin). */
const PhoneSourceFormPage = ({ id }: { readonly id?: string | undefined }) => {
  const { colors } = useTheme();
  const queries = useApiQueries();
  const sources = useQuery({ ...queries.sources(), enabled: id !== undefined });
  const heading = id === undefined ? m.source_add() : m.source_edit();
  const found = id === undefined ? undefined : sources.data?.find((item) => item.id === id);
  // A source just deleted stays on the page until the page has gone back.
  const [last, setLast] = useState(found);
  if (found !== undefined && found !== last) setLast(found);
  const source = found ?? last;
  if (id !== undefined && sources.isError) {
    return (
      <PageStatus
        heading={heading}
        title={readProblem(sources.error)}
        onRetry={() => void sources.refetch()}
      />
    );
  }
  if (id !== undefined && sources.data === undefined) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }}>
        <BackHeader title={heading} />
        <FormSkeleton fields={4} />
      </View>
    );
  }
  if (id !== undefined && source === undefined) {
    return <PageStatus heading={heading} title={m.error_not_found()} />;
  }
  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === "ios" ? "padding" : undefined}
      style={{ flex: 1, backgroundColor: colors.bg }}
    >
      <SourceFormBody source={source} />
    </KeyboardAvoidingView>
  );
};

/** PhoneSourceForm behind the admin gate. */
export const PhoneSourceForm = ({ id }: { readonly id?: string | undefined }) => (
  <AdminOnly heading={id === undefined ? m.source_add() : m.source_edit()}>
    <PhoneSourceFormPage id={id} />
  </AdminOnly>
);
