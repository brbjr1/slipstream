import type { RecordingEntry } from "@slipstream/api";
import {
  deletedWith,
  isFlipped,
  isPlayable,
  type LibraryGroup,
  orderedShows,
} from "@slipstream/domain";
import { m, pathLabels } from "@slipstream/i18n";
import { FlashList } from "@shopify/flash-list";
import { useRouter } from "expo-router";
import { useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { pictureFor } from "../../data/artwork.ts";
import {
  cardMeta,
  channelShelves,
  dateShelves,
  type EntryShelf,
  libraryCard,
  type LibraryFilter,
  librarySortStore,
} from "../../data/library.ts";
import { useStore } from "../../data/store.ts";
import { householdZone } from "../../data/zone.ts";
import { useFrame } from "../../theme/frame.ts";
import { useTheme } from "../../theme/theme.ts";
import { Chip } from "../../ui/Chip.tsx";
import { FocusButton } from "../../ui/FocusButton.tsx";
import { Icon, type IconName } from "../../ui/Icon.tsx";
import { StatusScreen } from "../../ui/StatusScreen.tsx";
import { EmptyState } from "../EmptyState.tsx";
import { Thumb } from "../Thumb.tsx";
import { LibrarySkeleton } from "../PhoneSkeletons.tsx";
import { DeleteShowSheet } from "../../recordings/DeleteShowSheet.tsx";
import { LibrarySortBar } from "../../recordings/LibrarySortBar.tsx";
import { useLibraryView } from "../../recordings/use-recordings.ts";
import { useNow } from "../../ui/use-now.ts";
import { groupHref, recordingHref } from "../../routes.ts";
import { EntryRow } from "./EntryRow.tsx";

/** One item of the list: a place's tile, or by date and channel a heading or a recording's row. */
type LibraryItem =
  | {
      readonly kind: "tile";
      readonly key: string;
      readonly group: LibraryGroup<RecordingEntry>;
    }
  | {
      readonly kind: "heading";
      readonly key: string;
      /** Everything of the day or channel, also what the filter hides: what Delete… is about. */
      readonly shelf: EntryShelf;
    }
  | { readonly kind: "row"; readonly key: string; readonly entry: RecordingEntry };

/** A link row under the title: Scheduled, Needs attention, with its count. */
const LinkRow = ({
  icon,
  label,
  count,
  tone,
  onPress,
}: {
  readonly icon: IconName;
  readonly label: string;
  readonly count: number;
  readonly tone?: "warn" | undefined;
  readonly onPress: () => void;
}) => {
  const { colors, em, fonts } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label}, ${count}`}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 0.8 * em,
        paddingHorizontal: 0.9 * em,
        paddingVertical: 0.8 * em,
        backgroundColor: pressed ? colors.raised : "transparent",
      })}
    >
      <Icon name={icon} size={1.3 * em} color={tone === "warn" ? colors.warnText : colors.fg2} />
      <Text
        numberOfLines={1}
        style={{ flex: 1, fontFamily: fonts.fUiSemiBold, fontSize: 0.9 * em, color: colors.fg }}
      >
        {label}
      </Text>
      <Text style={{ fontFamily: fonts.fMono, fontSize: 0.85 * em, color: colors.fg3 }}>
        {count}
      </Text>
    </Pressable>
  );
};

/** A place of the library as a tile: the newest recording's picture, the name and the counts. */
const GroupTile = ({
  group,
  onPress,
}: {
  readonly group: LibraryGroup<RecordingEntry>;
  readonly onPress: () => void;
}) => {
  const { colors, em, fonts } = useTheme();
  // The newest recording with a picture, else the newest (a running one may have none yet).
  const newest = group.entries.find((entry) => pictureFor(entry) !== undefined) ?? group.entries[0];
  if (newest === undefined) return null;
  const counts = [
    m.library_tile_count({ count: group.entries.length }),
    ...(group.newCount > 0 ? [m.library_tile_new({ count: group.newCount })] : []),
  ].join(" · ");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${group.name}, ${counts}`}
      onPress={onPress}
      style={({ pressed }) => ({ gap: 0.4 * em, opacity: pressed ? 0.7 : 1 })}
    >
      <Thumb subject={newest} />
      <Text
        numberOfLines={1}
        style={{ fontFamily: fonts.fUiSemiBold, fontSize: 0.92 * em, color: colors.fg }}
      >
        {group.name}
      </Text>
      <Text
        numberOfLines={1}
        style={{ fontFamily: fonts.fUi, fontSize: 0.8 * em, color: colors.fg3 }}
      >
        {counts}
      </Text>
    </Pressable>
  );
};

/**
 * The phone library (the web's "Collections & shows" on a phone): the title with All and
 * Unwatched, Scheduled, Series recordings and Problems as links, what records now as a row of pictures, then
 * every place as a grid of tiles (two beside each other on a phone), or every recording as rows under its day or channel
 * with Delete… beside it, in the order Sort says (remembered on this device). A place with one recording opens that recording's page;
 * one with more opens the place.
 */
export const PhoneLibrary = () => {
  const { colors, em, fonts, radii } = useTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { width, tiles } = useFrame();
  const [filter, setFilter] = useState<LibraryFilter>("all");
  const sort = useStore(librarySortStore);
  const flipped = isFlipped(sort);
  const [deleting, setDeleting] = useState<EntryShelf | undefined>(undefined);
  const now = useNow(60_000);
  const library = useLibraryView(filter, now);
  const labels = pathLabels();

  if (library.loading) {
    return (
      <View
        style={{ flex: 1, backgroundColor: colors.bg, paddingTop: insets.top + em, gap: 0.8 * em }}
      >
        <Text
          style={{
            fontFamily: fonts.fUiSemiBold,
            fontSize: 1.9 * em,
            color: colors.fg,
            paddingHorizontal: em,
          }}
        >
          {m.nav_recordings()}
        </Text>
        <LibrarySkeleton />
      </View>
    );
  }
  if (library.error !== null) {
    return (
      <StatusScreen
        title={m.library_error_title()}
        actions={<FocusButton label={m.action_try_again()} onPress={library.retry} />}
      />
    );
  }
  const side = em;
  const gap = 0.8 * em;
  const tileWidth = (width - 2 * side - (tiles - 1) * gap) / tiles;
  const runningWidth = Math.min(15 * em, width * 0.7);
  const openGroup = (group: LibraryGroup<RecordingEntry>) => {
    const only = group.entries.length === 1 ? group.entries[0] : undefined;
    router.push(only === undefined ? groupHref(group.key) : recordingHref(only.id));
  };

  const shown = library.groups
    .flatMap((group) => group.entries)
    .filter((entry) => entry.state !== "recording");
  const shelvesOf = (entries: readonly RecordingEntry[]) =>
    sort.by === "date"
      ? dateShelves(entries, { now, timeZone: householdZone(), labels }, flipped)
      : channelShelves(entries, { channels: library.channels, labels }, flipped);
  const whole = new Map(
    sort.by === "title"
      ? []
      : shelvesOf(library.all.filter(isPlayable)).map((shelf) => [shelf.key, shelf]),
  );
  const items: readonly LibraryItem[] =
    sort.by === "title"
      ? orderedShows(library.groups, sort).map((group) => ({
          kind: "tile",
          key: group.key,
          group,
        }))
      : shelvesOf(shown).flatMap((shelf): readonly LibraryItem[] => [
          { kind: "heading", key: shelf.key, shelf: whole.get(shelf.key) ?? shelf },
          ...shelf.entries.map((entry): LibraryItem => ({ kind: "row", key: entry.id, entry })),
        ]);

  const header = (
    <View style={{ gap: 1.1 * em, paddingBottom: 0.6 * em }}>
      <View style={{ paddingHorizontal: side, gap: 0.8 * em }}>
        <Text
          accessibilityRole="header"
          numberOfLines={1}
          style={{ fontFamily: fonts.fUiSemiBold, fontSize: 1.9 * em, color: colors.fg }}
        >
          {m.nav_recordings()}
        </Text>
        <View accessibilityRole="radiogroup" style={{ flexDirection: "row", gap: 0.5 * em }}>
          <FocusButton
            label={m.recordings_filter_all()}
            variant={filter === "all" ? "default" : "ghost"}
            size={0.85}
            selected={filter === "all"}
            onPress={() => setFilter("all")}
          />
          <FocusButton
            label={m.recordings_filter_unwatched()}
            variant={filter === "unwatched" ? "default" : "ghost"}
            size={0.85}
            selected={filter === "unwatched"}
            onPress={() => setFilter("unwatched")}
          />
        </View>
        <View
          style={{ borderRadius: radii.rL, backgroundColor: colors.surface, overflow: "hidden" }}
        >
          <LinkRow
            icon="clock"
            label={m.library_title_scheduled()}
            count={library.scheduled}
            onPress={() => router.push("/recordings/scheduled")}
          />
          <LinkRow
            icon="series"
            label={m.series_title()}
            count={library.series}
            onPress={() => router.push("/recordings/series")}
          />
          <LinkRow
            icon="warn"
            label={m.recordings_tab_problems()}
            count={library.attention}
            tone={library.attention > 0 ? "warn" : undefined}
            onPress={() => router.push("/recordings/problems")}
          />
        </View>
      </View>
      {library.running.length === 0 ? null : (
        <View style={{ gap: 0.6 * em }}>
          <Text
            style={{
              fontFamily: fonts.fUiSemiBold,
              fontSize: 1.1 * em,
              color: colors.fg,
              paddingHorizontal: side,
            }}
          >
            {m.recordings_recording_now()}
          </Text>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ gap, paddingHorizontal: side }}
          >
            {library.running.map((entry) => {
              const card = libraryCard(entry, library.names, labels);
              return (
                <Pressable
                  key={entry.id}
                  accessibilityRole="button"
                  accessibilityLabel={entry.title}
                  onPress={() => router.push(recordingHref(entry.id))}
                  style={{ width: runningWidth, gap: 0.4 * em }}
                >
                  <Thumb
                    subject={entry}
                    width={runningWidth}
                    badge={<Chip label={m.status_recording()} tone="rec" size={0.72} />}
                  />
                  <Text
                    numberOfLines={1}
                    style={{ fontFamily: fonts.fUiSemiBold, fontSize: 0.92 * em, color: colors.fg }}
                  >
                    {entry.title}
                  </Text>
                  <Text
                    numberOfLines={1}
                    style={{ fontFamily: fonts.fUi, fontSize: 0.8 * em, color: colors.fg3 }}
                  >
                    {cardMeta(card)}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>
      )}
      {library.groups.length === 0 ? null : (
        <View style={{ gap: 0.6 * em }}>
          <Text
            style={{
              fontFamily: fonts.fUiSemiBold,
              fontSize: 1.1 * em,
              color: colors.fg,
              paddingHorizontal: side,
            }}
          >
            {m.library_shows()}
          </Text>
          <View style={{ paddingHorizontal: side }}>
            <LibrarySortBar />
          </View>
        </View>
      )}
    </View>
  );

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <FlashList
        data={items}
        // The list only reads its number of columns when it is made.
        key={tiles}
        numColumns={tiles}
        keyExtractor={(item) => item.key}
        getItemType={(item) => item.kind}
        overrideItemLayout={(layout, item) => {
          layout.span = item.kind === "tile" ? 1 : tiles;
        }}
        contentContainerStyle={{ paddingTop: insets.top + em, paddingBottom: 1.5 * em }}
        ListHeaderComponent={header}
        ListEmptyComponent={
          <EmptyState title={m.recordings_empty()} body={m.recordings_empty_hint()} />
        }
        renderItem={({ item, index }) =>
          item.kind === "heading" ? (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 0.8 * em,
                paddingLeft: side,
                paddingRight: 0.4 * em,
                paddingTop: 0.9 * em,
                paddingBottom: 0.3 * em,
              }}
            >
              <Text
                accessibilityRole="header"
                numberOfLines={2}
                style={{
                  flex: 1,
                  fontFamily: fonts.fUiSemiBold,
                  fontSize: 1.05 * em,
                  color: colors.fg,
                }}
              >
                {item.shelf.title}
              </Text>
              {deletedWith(item.shelf.entries, "all").length === 0 ? null : (
                <FocusButton
                  label={m.library_delete_ask()}
                  spoken={m.library_delete_from({ name: item.shelf.title })}
                  icon="delete"
                  variant="ghost"
                  size={0.8}
                  onPress={() => setDeleting(item.shelf)}
                />
              )}
            </View>
          ) : item.kind === "row" ? (
            <EntryRow
              entry={item.entry}
              card={libraryCard(item.entry, library.names, labels)}
              title={
                item.entry.subtitle === undefined
                  ? undefined
                  : `${item.entry.title} · ${item.entry.subtitle}`
              }
              onPress={() => router.push(recordingHref(item.entry.id))}
            />
          ) : (
            <View
              style={{
                // Every column is equally wide, but the first starts at the page's edge.
                width: tileWidth,
                marginLeft: side + (index % tiles) * (tileWidth + gap - width / tiles),
                paddingBottom: 1.1 * em,
              }}
            >
              <GroupTile group={item.group} onPress={() => openGroup(item.group)} />
            </View>
          )
        }
      />
      {deleting === undefined ? null : (
        <DeleteShowSheet
          name={deleting.title}
          entries={deleting.entries}
          onClose={() => setDeleting(undefined)}
        />
      )}
    </View>
  );
};
