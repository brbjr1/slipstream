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

/** A recording page's picture: the column's width, less where it would fill the whole screen. */
export const useDetailPicture = () => {
  const { wide, column } = useFrame();
  const { height } = useWindowDimensions();
  return { width: wide ? Math.min(column, 0.9 * height) : column };
};
