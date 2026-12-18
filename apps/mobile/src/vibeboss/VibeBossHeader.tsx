import { Image } from "expo-image";
import { useId } from "react";
import { useWindowDimensions, View } from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";

import { useNativeColumnLayoutMetrics } from "../native/native-layout-metrics";
import { useBarInset } from "../components/ui/useBarInset";
import { useAppearancePreferences } from "../features/settings/appearance/AppearancePreferencesProvider";
import { savedImage, useBrandPreferences } from "./appearance";

// SidebarChrome uses an 80px figure lifted by 32px. Extend the wash under the
// status bar, but keep the visible face aligned with the navigation controls.
const FADE = [
  [0, 0],
  [0.28, 0],
  [0.4, 0.1],
  [0.52, 0.3],
  [0.64, 0.58],
  [0.75, 0.82],
  [0.85, 0.96],
  [0.93, 1],
  [1, 1],
] as const;

export function VibeBossHeader() {
  const id = useId();
  const { themeAppearance, themeVariables } = useAppearancePreferences();
  const preferences = useBrandPreferences();
  const custom = savedImage(preferences?.avatarImage);
  const dimensions = useWindowDimensions();
  const width = useNativeColumnLayoutMetrics()?.width ?? dimensions.width;
  const inset = useBarInset();
  const surface = themeVariables["--color-screen"];
  const dark = themeAppearance === "dark";
  const start = dark ? "#052f4a" : "#b8e6fe";
  const middle = dark ? "#1e1a4d" : "#e0e7ff";
  const height = Math.max(inset, 64);
  const band = Math.min(height, 80);
  const figure = band * 1.25;
  const fadeHeight = band * 0.75;
  // Leave both toolbar buttons clear even before the first search creates a history.
  const right = 104;
  const imageWidth = Math.min(figure * 1.21, Math.max(0, width - right - 104));
  const left = Math.max(0, width - right - imageWidth);
  const stop = (fraction: number) => (left + fraction * imageWidth) / Math.max(1, width);
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        height,
        overflow: "hidden",
        backgroundColor: surface,
      }}
    >
      <Image
        source={custom ?? require("../../../web/src/assets/vibeboss-fangge-half.webp")}
        contentFit="cover"
        contentPosition="top"
        style={{
          position: "absolute",
          right,
          width: imageWidth,
          height: custom ? height : figure,
          top: custom ? 0 : height - band + 8 - 32,
          borderRadius: custom && preferences?.roundAvatar ? imageWidth / 2 : 0,
          opacity: 0.9,
        }}
      />
      {/* UIKit adjusts the inset after mount. Recreate the gradient at its final bounds. */}
      <Svg key={height} width="100%" height={height} style={{ position: "absolute", top: 0 }}>
        <Defs>
          <LinearGradient id={id + "-band"} x1="0%" x2="100%" y1="0%" y2="0%">
            <Stop offset="0" stopColor={start} />
            <Stop offset={stop(0)} stopColor={middle} />
            <Stop offset={stop(0.5)} stopColor={middle} stopOpacity={0} />
            <Stop offset={stop(0.72)} stopColor={surface} stopOpacity={0} />
            <Stop offset={stop(1)} stopColor={surface} />
            <Stop offset="1" stopColor={surface} />
          </LinearGradient>
          <LinearGradient id={id + "-fade"} x1="0%" x2="0%" y1="0%" y2="100%">
            {FADE.map(([offset, opacity]) => (
              <Stop
                key={offset}
                offset={offset === 0 ? 0 : 1 - ((1 - offset) * fadeHeight) / height}
                stopColor={surface}
                stopOpacity={opacity}
              />
            ))}
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill={`url(#${id}-band)`} />
        <Rect width="100%" height="100%" fill={`url(#${id}-fade)`} />
      </Svg>
    </View>
  );
}
