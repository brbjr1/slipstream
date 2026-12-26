import { m } from "@slipstream/i18n";
import { Pressable, Text } from "react-native";
import { useTheme } from "../theme/theme.ts";

/**
 * "Skip commercials" while a break plays, and "Skipped 3:10 · Go back" right after a skip. A
 * button on the phone; on TV it names the remote's key, since Right and Left do it themselves
 * while the controls are hidden (`Player.tsx`).
 */
export const BreakPill = ({
  raised,
  skip,
  back,
  skipped,
}: {
  /** The controls show: sit above them. */
  readonly raised: boolean;
  readonly skip: (() => void) | undefined;
  readonly back: (() => void) | undefined;
  /** How much the last skip skipped ("3:10"), while it can be taken back. */
  readonly skipped: string | undefined;
}) => {
  const { colors, em, fonts, isTV } = useTheme();
  const text =
    skipped !== undefined
      ? `${m.player_break_skipped({ clock: skipped })} · ${isTV ? m.player_break_back_tv() : m.player_break_back()}`
      : skip === undefined
        ? undefined
        : isTV
          ? m.player_break_skip_tv()
          : m.player_break_skip();
  if (text === undefined) return null;
  return (
    <Pressable
      accessibilityRole={isTV ? "text" : "button"}
      focusable={!isTV}
      onPress={isTV ? undefined : (back ?? skip)}
      style={{
        position: "absolute",
        right: (isTV ? 4 : 1.5) * em,
        bottom: (isTV ? 3 : raised ? 11 : 1.5) * em,
        paddingHorizontal: 1.2 * em,
        paddingVertical: (isTV ? 0.6 : 0.8) * em,
        borderRadius: 2 * em,
        backgroundColor: colors.media,
      }}
    >
      <Text
        style={{
          fontFamily: fonts.fUiSemiBold,
          fontSize: (isTV ? 1.3 : 1) * em,
          color: colors.fg,
          fontVariant: ["tabular-nums"],
        }}
      >
        {text}
      </Text>
    </Pressable>
  );
};
