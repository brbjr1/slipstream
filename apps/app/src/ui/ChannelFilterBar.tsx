import type { ChannelFilter } from "@slipstream/domain";
import { channelFilterLabel, m } from "@slipstream/i18n";
import { useState } from "react";
import { Pressable, ScrollView, Text } from "react-native";
import { setChannelFilter } from "../data/channel-filter.ts";
import { useTheme } from "../theme/theme.ts";

/**
 * Which channels a guide shows: one row of buttons that scrolls sideways, the one in effect
 * raised. On TV each is focusable and the focused one fills amber, as every focus does. Nothing
 * for a lineup without groups or favourites.
 */
export const ChannelFilterBar = ({
  filters,
  filter,
  inset = 0,
  preferredFocus = false,
  onFocus,
  onPick,
}: {
  readonly filters: readonly ChannelFilter[];
  readonly filter: ChannelFilter;
  /** Space before the first and after the last button, dp. */
  readonly inset?: number;
  /** TV: the filter in effect takes the focus. */
  readonly preferredFocus?: boolean;
  readonly onFocus?: () => void;
  /** After a pick took effect. */
  readonly onPick?: () => void;
}) => {
  const { em } = useTheme();
  if (filters.length < 2) return null;
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      accessibilityRole="radiogroup"
      accessibilityLabel={m.guide_categories_label()}
      style={{ flexGrow: 0, flexShrink: 1 }}
      contentContainerStyle={{ gap: 0.5 * em, paddingHorizontal: inset, alignItems: "center" }}
    >
      {filters.map((candidate) => (
        <FilterButton
          key={candidate}
          label={channelFilterLabel(candidate)}
          chosen={candidate === filter}
          preferredFocus={preferredFocus && candidate === filter}
          onFocus={onFocus}
          onPress={() => {
            setChannelFilter(candidate);
            onPick?.();
          }}
        />
      ))}
    </ScrollView>
  );
};

const FilterButton = ({
  label,
  chosen,
  preferredFocus,
  onFocus,
  onPress,
}: {
  readonly label: string;
  readonly chosen: boolean;
  readonly preferredFocus: boolean;
  readonly onFocus: (() => void) | undefined;
  readonly onPress: () => void;
}) => {
  const { colors, em, fonts, isTV } = useTheme();
  const [focused, setFocused] = useState(false);
  const lit = isTV && focused;
  return (
    <Pressable
      onPress={onPress}
      onFocus={() => {
        setFocused(true);
        onFocus?.();
      }}
      onBlur={() => setFocused(false)}
      hasTVPreferredFocus={preferredFocus}
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityState={{ checked: chosen }}
      hitSlop={{ top: 0.4 * em, bottom: 0.4 * em }}
      style={({ pressed }) => ({
        paddingVertical: 0.5 * em,
        paddingHorizontal: 1.1 * em,
        borderRadius: 2 * em,
        borderWidth: 1,
        borderColor: lit ? colors.brand : chosen ? colors.fg2 : colors.line,
        backgroundColor: lit ? colors.brand : chosen ? colors.raised : "transparent",
        opacity: pressed ? 0.6 : 1,
      })}
    >
      <Text
        numberOfLines={1}
        style={{
          fontFamily: fonts.fUiSemiBold,
          fontSize: em,
          color: lit ? colors.onBrand : chosen ? colors.fg : colors.fg2,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
};
