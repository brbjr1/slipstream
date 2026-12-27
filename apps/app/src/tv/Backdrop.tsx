import { StyleSheet, View } from "react-native";
import { type ArtworkSubject, pictureFor } from "../data/artwork.ts";
import { fade } from "../theme/palette.ts";
import { useTheme } from "../theme/theme.ts";
import { Artwork } from "../ui/Artwork.tsx";

/**
 * The TV screen's backdrop (Infuse, Torsher): the focused programme's picture across the whole
 * screen, fading into the background to the left and to the bottom so the title on it and the
 * rows under it stay readable. Without a picture it stays the plain dark ground: a channel
 * logo blown up behind the rows reads as broken.
 */
export const Backdrop = ({ subject }: { readonly subject: ArtworkSubject | undefined }) => {
  const { colors, em } = useTheme();
  const bg = colors.bg;
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      {subject === undefined || pictureFor(subject) === undefined ? null : (
        <View style={[StyleSheet.absoluteFill, { left: "30%" }]}>
          <Artwork subject={subject} logoHeight={8 * em} />
        </View>
      )}
      <View
        style={[
          StyleSheet.absoluteFill,
          {
            backgroundImage: [
              `linear-gradient(to bottom, ${fade(bg, 0)} 35%, ${fade(bg, 0.85)} 62%, ${bg})`,
              `linear-gradient(to right, ${bg} 38%, ${fade(bg, 0.55)} 62%, ${fade(bg, 0.05)})`,
            ].join(", "),
          },
        ]}
      />
    </View>
  );
};
