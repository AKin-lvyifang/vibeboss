import { Image } from "expo-image";
import { useEffect, useState } from "react";
import { Animated, Easing, StyleSheet } from "react-native";

import { savedImage, useBrandPreferences } from "./appearance";

export function VibeBossSplash() {
  const preferences = useBrandPreferences();
  const [enabled] = useState(
    () => preferences !== undefined && preferences.splashAnimation !== false,
  );
  const [custom] = useState(() => (enabled ? savedImage(preferences?.splashImage) : null));
  const [progress] = useState(() => new Animated.Value(0));
  const [finished, setFinished] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- run once after the native launch screen yields to the app
  useEffect(() => {
    if (!enabled) return;
    const animation = Animated.timing(progress, {
      toValue: 1400,
      duration: 1400,
      easing: Easing.linear,
      useNativeDriver: true,
    });
    animation.start(({ finished }) => {
      if (finished) setFinished(true);
    });
    return () => animation.stop();
  }, [enabled, progress]);
  if (!enabled || finished) return null;
  const pop = progress.interpolate({
    inputRange: [0, 420],
    outputRange: [0, 1],
    extrapolate: "clamp",
    easing: Easing.bezier(0.34, 1.56, 0.64, 1),
  });
  const wave = progress.interpolate({
    inputRange: [350, 575, 1025, 1250],
    outputRange: ["0deg", "-14deg", "12deg", "0deg"],
    easing: Easing.inOut(Easing.ease),
    extrapolate: "clamp",
  });
  return (
    <Animated.View
      pointerEvents="none"
      accessibilityElementsHidden
      className="absolute inset-0 items-center justify-center bg-screen"
      style={{
        opacity: progress.interpolate({
          inputRange: [1250, 1400],
          outputRange: [1, 0],
          extrapolate: "clamp",
        }),
      }}
    >
      <Animated.View
        style={{
          width: custom ? 240 : 160,
          height: 240,
          opacity: pop,
          transform: [
            { scale: pop.interpolate({ inputRange: [0, 1], outputRange: [0.85, 1] }) },
            { translateY: pop.interpolate({ inputRange: [0, 1], outputRange: [8, 0] }) },
          ],
        }}
      >
        {!custom && (
          <Animated.View
            style={[
              StyleSheet.absoluteFill,
              { transformOrigin: "24% 63%", transform: [{ rotate: wave }] },
            ]}
          >
            <Image
              source={require("../../../web/public/vibeboss-splash-hand.webp")}
              style={StyleSheet.absoluteFill}
              contentFit="contain"
            />
          </Animated.View>
        )}
        <Image
          source={custom ?? require("../../../web/public/vibeboss-splash-body.webp")}
          style={StyleSheet.absoluteFill}
          contentFit="contain"
        />
      </Animated.View>
    </Animated.View>
  );
}
