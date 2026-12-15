import { Image } from "expo-image";
import { View } from "react-native";

import { savedImage, useBrandPreferences } from "./appearance";

// Same fractional crop as the desktop HUD, clamped to the 399 × 600 figure.
const crop = { centerX: 0.5, centerY: 0.275, size: 0.84 };

export function VibeBossAvatar({ size }: { readonly size: number }) {
  const preferences = useBrandPreferences();
  const custom = savedImage(preferences?.avatarImage);
  const width = custom ? size : size / crop.size;
  const height = custom ? size : width * (600 / 399);
  return (
    <View
      style={{
        width: size,
        height: size,
        overflow: "hidden",
        borderRadius: preferences?.roundAvatar ? size / 2 : size / 5,
      }}
    >
      <Image
        source={custom ?? require("../../../web/public/vibeboss-hud-figure.webp")}
        style={{
          width,
          height,
          left: size / 2 - width * crop.centerX,
          top: custom ? 0 : Math.min(0, size / 2 - height * crop.centerY),
        }}
      />
    </View>
  );
}
