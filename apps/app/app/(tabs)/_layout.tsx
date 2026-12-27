import { type BottomTabBarProps, Tabs } from "expo-router/tabs";
import { PhoneTabBar } from "../../src/phone/PhoneTabBar.tsx";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useFrame } from "../../src/theme/frame.ts";
import { useTheme } from "../../src/theme/theme.ts";

const phoneTabBar = (props: BottomTabBarProps) => <PhoneTabBar {...props} />;
// On TV the rail inside each screen is the navigation.
const noTabBar = () => null;

/**
 * Home, Guide, Recordings and Settings as tabs: switching swaps the screen in place, on phones
 * with a short fade (nothing stacks, each keeps its scroll), and Back from any of them goes Home.
 * Phones get the tab bar at the thumb, wide windows (tablets, a phone sideways) at the side; on TV
 * the rail inside each screen moves between them instead.
 */
export default function TabsLayout() {
  const { colors, isTV } = useTheme();
  const { wide } = useFrame();
  const insets = useSafeAreaInsets();
  return (
    <Tabs
      backBehavior="firstRoute"
      tabBar={isTV ? noTabBar : phoneTabBar}
      screenOptions={{
        headerShown: false,
        // On TV each screen draws the rail: a fade would blink it, and a slow box shows that as black.
        animation: isTV ? "none" : "fade",
        tabBarPosition: wide ? "left" : "bottom",
        sceneStyle: {
          backgroundColor: colors.bg,
          // The bar covers these edges when it is at the bottom, and the left one at the side.
          ...(wide ? { paddingRight: insets.right, paddingBottom: insets.bottom } : {}),
        },
      }}
    >
      <Tabs.Screen name="index" />
      <Tabs.Screen name="guide" />
      <Tabs.Screen name="recordings" />
      <Tabs.Screen name="settings" />
    </Tabs>
  );
}
