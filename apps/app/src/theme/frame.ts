import { useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { frameOf } from "./palette.ts";
import { useTheme } from "./theme.ts";

/** The room a phone or tablet screen has inside the tabs, and whether they stand at the side. */
export const useFrame = () => {
  const { em, isTV } = useTheme();
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  return frameOf(isTV, width, insets.left + insets.right, em);
};

/** A recording page's picture: as wide as the column, cut in height where it would fill the screen. */
export const useDetailPicture = () => {
  const { wide, column } = useFrame();
  const { height } = useWindowDimensions();
  const full = (column * 9) / 16;
  return { width: column, height: wide ? Math.min(full, 0.5 * height) : full };
};
