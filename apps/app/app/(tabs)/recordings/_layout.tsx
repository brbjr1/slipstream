import { Stack } from "expo-router";
import { useFrame } from "../../../src/theme/frame.ts";
import { useTheme } from "../../../src/theme/theme.ts";

/**
 * The Recordings tab's own stack (phones): the library, a place, a recording, Scheduled and
 * Problems push inside the tab, so the tab bar stays and Back walks up.
 */
export default function RecordingsLayout() {
  const { colors, isTV } = useTheme();
  const { width, column } = useFrame();
  return (
    <Stack
      screenOptions={{
        headerShown: false,
        // One centred column on a tablet.
        contentStyle: { backgroundColor: colors.bg, paddingHorizontal: (width - column) / 2 },
        // On TV each page draws the rail itself: a fade keeps it in place where Android's
        // zoom would carry it along with the page.
        animation: isTV ? "fade" : "default",
      }}
    >
      {/* The library's grid takes the whole width. */}
      <Stack.Screen name="index" options={{ contentStyle: { backgroundColor: colors.bg } }} />
    </Stack>
  );
}
