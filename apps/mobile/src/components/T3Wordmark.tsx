import type { ColorValue } from "react-native";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";

const ThemedPath = withUniwind(Path);

export function T3Wordmark(props: {
  readonly height: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
}) {
  const aspectRatio = 1;
  return (
    <Svg
      accessibilityLabel="VibeBoss"
      height={props.height}
      width={props.height * aspectRatio}
      viewBox="0 0 64 64"
    >
      <ThemedPath
        fillRule="evenodd"
        d="M18 32L9 17L23 22L32 9L41 22L55 17L46 32Z M10 34H54Q62 34 62 42V49Q62 59 52 59H12Q2 59 2 49V42Q2 34 10 34Z M15 42V50H25V42Z M39 42V50H49V42Z"
        color={props.color}
        colorClassName={props.colorClassName}
        fill="currentColor"
      />
    </Svg>
  );
}
