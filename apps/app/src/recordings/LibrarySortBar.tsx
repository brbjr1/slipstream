import {
  flipSort,
  isFlipped,
  libraryGroupings,
  libraryOrder,
  showOrders,
} from "@slipstream/domain";
import { m } from "@slipstream/i18n";
import { ScrollView, Text, View } from "react-native";
import { librarySortStore } from "../data/library.ts";
import { useStore } from "../data/store.ts";
import { useTheme } from "../theme/theme.ts";
import { FocusButton } from "../ui/FocusButton.tsx";

const groupings = {
  title: m.recordings_group_title,
  date: m.recordings_group_date,
  channel: m.recordings_group_channel,
} as const;

const orders = {
  name: m.recordings_order_name,
  recorded: m.recordings_order_recorded,
} as const;

/** What the Sort button says aloud, by order: as it is, and turned round. */
const spoken = {
  name: [m.recordings_sort_az, m.recordings_sort_za],
  recorded: [m.recordings_sort_newest, m.recordings_sort_oldest],
  date: [m.recordings_sort_newest, m.recordings_sort_oldest],
  channel: [m.recordings_sort_lowest, m.recordings_sort_highest],
} as const;

/**
 * How the library is grouped, what orders the shows (only by title), and Sort, whose arrow points
 * down for the usual direction and up when turned round. One row on TV, two on a phone.
 */
export const LibrarySortBar = ({
  target,
  onFocus,
}: {
  /** What asks for focus now (useReturnFocus). */
  readonly target?: string | undefined;
  readonly onFocus?: () => void;
}) => {
  const { colors, em, fonts, isTV } = useTheme();
  const sort = useStore(librarySortStore);
  const flipped = isFlipped(sort);
  const focus = onFocus === undefined ? {} : { onFocus };
  // At 0.8 the three groupings and Sort fit a phone's width.
  const size = isTV ? 0.85 : 0.8;
  const gap = (isTV ? 0.6 : 0.3) * em;
  const shows =
    sort.by === "title" ? (
      <View
        accessibilityRole="radiogroup"
        accessibilityLabel={m.recordings_order_label()}
        style={{ flexDirection: "row", alignItems: "center", gap }}
      >
        <Text style={{ fontFamily: fonts.fUi, fontSize: 0.85 * em, color: colors.fg3 }}>
          {m.recordings_order_label()}
        </Text>
        {showOrders.map((order) => (
          <FocusButton
            key={order}
            label={orders[order]()}
            variant={sort.shows === order ? "default" : "ghost"}
            size={size}
            selected={sort.shows === order}
            preferredFocus={target === `shows:${order}`}
            {...focus}
            onPress={() => librarySortStore.set({ ...sort, shows: order })}
          />
        ))}
      </View>
    ) : null;
  return (
    <View style={{ gap: 0.5 * em }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: isTV ? 2 * em : 0 }}>
        <ScrollView
          horizontal
          scrollEnabled={!isTV}
          showsHorizontalScrollIndicator={false}
          accessibilityRole="radiogroup"
          accessibilityLabel={m.recordings_view_label()}
          style={isTV ? { flexGrow: 0, overflow: "visible" } : { flex: 1 }}
          contentContainerStyle={{ gap }}
        >
          {libraryGroupings.map((by) => (
            <FocusButton
              key={by}
              label={groupings[by]()}
              variant={sort.by === by ? "default" : "ghost"}
              size={size}
              selected={sort.by === by}
              preferredFocus={target === `by:${by}`}
              {...focus}
              onPress={() => librarySortStore.set({ ...sort, by })}
            />
          ))}
        </ScrollView>
        {isTV ? shows : null}
        <FocusButton
          label={m.recordings_sort()}
          spoken={spoken[libraryOrder(sort)][flipped ? 1 : 0]()}
          icon={flipped ? "chevronUp" : "chevronDown"}
          iconLast
          variant="ghost"
          size={size}
          preferredFocus={target === "sort"}
          {...focus}
          onPress={() => librarySortStore.set(flipSort(sort))}
        />
      </View>
      {isTV ? null : shows}
    </View>
  );
};
