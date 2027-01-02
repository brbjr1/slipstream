import {
  type ChannelId,
  channelNumberLabel,
  epochMs,
  type GuideEntry,
  nameBesideNumber,
} from "@slipstream/domain";
import { formatters, m } from "@slipstream/i18n";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { FlatList, Pressable, Text, TVFocusGuideView, View } from "react-native";
import { useChannelFilter } from "../data/channel-filter.ts";
import { useToggleFavourite } from "../data/favourite.ts";
import { channelStripItems, type ChannelStripItem } from "../data/home.ts";
import { useApiQueries } from "../data/hooks.ts";
import { useTheme } from "../theme/theme.ts";
import { ChannelArt } from "../ui/ChannelArt.tsx";
import { useNow } from "../ui/use-now.ts";

/** A card's width and the gap after it, em. */
const CARD_EM = 20;
const GAP_EM = 1;

/** One channel: its logo and number, what airs now with how far it is, and what comes next. */
const ChannelCard = ({
  item,
  preferredFocus,
  onFocus,
  onPress,
  onLongPress,
}: {
  readonly item: ChannelStripItem;
  readonly preferredFocus: boolean;
  readonly onFocus: () => void;
  readonly onPress: () => void;
  readonly onLongPress: () => void;
}) => {
  const { colors, em, fonts, isTV, radii } = useTheme();
  // Only a TV shows focus, as on every button.
  const [hasFocus, setFocused] = useState(false);
  const focused = isTV && hasFocus;
  const { channel, now, next, progress } = item;
  const name = [
    channel.favourite ? "★" : "",
    channelNumberLabel(channel),
    nameBesideNumber(channel),
  ]
    .filter((part) => part !== "")
    .join(" ");
  const title = now?.title ?? m.guide_no_data();
  const quiet = { fontFamily: fonts.fUi, fontSize: em, color: colors.fg2 };
  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      onFocus={() => {
        setFocused(true);
        onFocus();
      }}
      onBlur={() => setFocused(false)}
      hasTVPreferredFocus={preferredFocus}
      accessibilityRole="button"
      accessibilityLabel={`${name}, ${title}`}
      style={{
        width: CARD_EM * em,
        padding: em,
        gap: 0.5 * em,
        borderRadius: radii.rL,
        borderWidth: 0.17 * em,
        borderColor: focused ? colors.brand : "transparent",
        backgroundColor: focused ? colors.raised : colors.surface,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 0.8 * em }}>
        <View style={{ width: 4.2 * em, height: 2.6 * em }}>
          <ChannelArt channelId={channel.id} height={2.6 * em} />
        </View>
        <Text numberOfLines={1} style={[quiet, { flex: 1 }]}>
          {name}
        </Text>
      </View>
      <Text
        numberOfLines={1}
        style={{ fontFamily: fonts.fUiSemiBold, fontSize: 1.2 * em, color: colors.fg }}
      >
        {title}
      </Text>
      <View style={{ height: 0.25 * em, borderRadius: em, backgroundColor: colors.scrim }}>
        <View
          style={{
            width: `${progress * 100}%`,
            height: "100%",
            borderRadius: em,
            backgroundColor: colors.fg2,
          }}
        />
      </View>
      <Text numberOfLines={1} style={quiet}>
        {next === undefined
          ? ""
          : `${formatters().time(new Date(epochMs(next.start)))} · ${next.title}`}
      </Text>
    </Pressable>
  );
};

/**
 * The mini guide's tiles: one card per channel in a row, starting at the one playing. OK or a
 * tap picks its channel; held, it opens the details of what airs there. It only reads the guide,
 * so looking around takes no stream.
 */
export const ChannelStrip = ({
  playing,
  covered,
  onPick,
  onProgramme,
}: {
  readonly playing: ChannelId | undefined;
  /** The details are open over the tiles; closed, the held card has the focus again. */
  readonly covered: boolean;
  readonly onPick: (channelId: ChannelId) => void;
  /** A card was held: what airs there now, to open its details. */
  readonly onProgramme: (programme: GuideEntry) => void;
}) => {
  const { em, isTV } = useTheme();
  const queries = useApiQueries();
  const channels = useQuery(queries.channels());
  const nowNext = useQuery(queries.nowNext());
  const now = useNow(30_000);
  const { shown } = useChannelFilter(channels.data, "miniGuide");
  const toggleFavourite = useToggleFavourite();
  const items = useMemo(
    () => channelStripItems(shown, nowNext.data ?? [], now),
    [shown, nowNext.data, now],
  );
  // Only the opening card asks for focus: the list drops cards far away, and the playing
  // channel's would take focus again each time it came back.
  const [entered, setEntered] = useState(false);
  const [held, setHeld] = useState<ChannelId | undefined>(undefined);
  if (items.length === 0) return null;
  const first = Math.max(
    0,
    items.findIndex((item) => item.channel.id === playing),
  );
  const stride = (CARD_EM + GAP_EM) * em;
  const pad = (isTV ? 4 : 1) * em;
  return (
    // Up leaves for the mini guide's switch; coming back, focus lands where it left.
    <TVFocusGuideView autoFocus trapFocusDown trapFocusLeft trapFocusRight>
      <FlatList
        horizontal
        data={items}
        keyExtractor={(item) => item.channel.id}
        renderItem={({ item, index }) => (
          <View style={{ width: stride }}>
            <ChannelCard
              item={item}
              preferredFocus={
                !covered &&
                (held === undefined ? !entered && index === first : item.channel.id === held)
              }
              onFocus={() => {
                setEntered(true);
                setHeld(undefined);
              }}
              onPress={() => onPick(item.channel.id)}
              onLongPress={() => {
                if (item.now === undefined) {
                  toggleFavourite(item.channel);
                  return;
                }
                setHeld(item.channel.id);
                onProgramme(item.now);
              }}
            />
          </View>
        )}
        // Without the padding, so the strip opens with the playing card clear of the screen's edge.
        getItemLayout={(_, index) => ({ length: stride, offset: stride * index, index })}
        initialScrollIndex={first}
        initialNumToRender={8}
        // Detached cards cannot take focus; the window already keeps the strip light.
        removeClippedSubviews={false}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ paddingHorizontal: pad }}
      />
    </TVFocusGuideView>
  );
};
