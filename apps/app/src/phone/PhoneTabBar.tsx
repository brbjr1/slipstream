import { m } from "@slipstream/i18n";
import type { BottomTabBarProps } from "expo-router/tabs";
import { Pressable, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useOffersRecordings } from "../data/use-offers-recordings.ts";
import { useFrame } from "../theme/frame.ts";
import { RAIL_EM } from "../theme/palette.ts";
import { useTheme } from "../theme/theme.ts";
import { Icon, type IconName } from "../ui/Icon.tsx";

const tabs: Readonly<Record<string, { readonly icon: IconName; readonly label: () => string }>> = {
  index: { icon: "home", label: () => m.nav_home() },
  guide: { icon: "guide", label: () => m.nav_guide() },
  recordings: { icon: "rec", label: () => m.nav_recordings() },
  settings: { icon: "gear", label: () => m.nav_settings() },
};

/**
 * The phone's tab bar (the web's phone tab bar), drawn for the tabs layout: Home, Guide,
 * Recordings and Settings at the thumb, each an icon over its word, the current one in the
 * foreground with its icon in amber. In a wide window it stands at the left (the web's rail).
 * Switching tabs swaps the screen in place; nothing stacks.
 */
export const PhoneTabBar = ({ state, navigateToTab }: BottomTabBarProps) => {
  const { colors, em, fonts } = useTheme();
  const insets = useSafeAreaInsets();
  const { wide } = useFrame();
  const recordings = useOffersRecordings();
  return (
    <View
      accessibilityRole="tablist"
      style={{
        backgroundColor: colors.surface,
        borderColor: colors.line,
        ...(wide
          ? {
              width: RAIL_EM * em + insets.left,
              paddingLeft: insets.left,
              paddingTop: insets.top + 0.5 * em,
              borderRightWidth: 1,
            }
          : {
              flexDirection: "row",
              height: 3.9 * em + insets.bottom,
              paddingBottom: insets.bottom,
              borderTopWidth: 1,
            }),
      }}
    >
      {state.routes.map((route, index) => {
        const tab = tabs[route.name];
        // Every tab has an entry; a route without one draws nothing.
        if (tab === undefined || (route.name === "recordings" && !recordings)) return null;
        const active = index === state.index;
        return (
          <Pressable
            key={route.key}
            accessibilityRole="tab"
            accessibilityLabel={tab.label()}
            accessibilityState={{ selected: active }}
            onPress={() => {
              if (!active) navigateToTab(route.key);
            }}
            style={{
              ...(wide ? { height: 4.4 * em } : { flex: 1 }),
              alignItems: "center",
              justifyContent: "center",
              gap: 0.25 * em,
            }}
          >
            <Icon name={tab.icon} size={1.5 * em} color={active ? colors.brand : colors.fg3} />
            {/* Capped and on one line: larger, a long word would push its icon out of the bar. */}
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={1.3}
              style={{
                fontFamily: active ? fonts.fUiSemiBold : fonts.fUi,
                fontSize: 0.78 * em,
                color: active ? colors.fg : colors.fg3,
              }}
            >
              {tab.label()}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
};
