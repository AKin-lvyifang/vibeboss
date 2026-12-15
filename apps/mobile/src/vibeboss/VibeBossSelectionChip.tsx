import { useGT } from "gt-react-native";
import { Pressable } from "react-native";

import { Chip } from "../components/ui/Chip";
import { useAppearancePreferences } from "../features/settings/appearance/AppearancePreferencesProvider";

export function VibeBossSelectionChip(props: {
  readonly selected?: boolean;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const { themeAppearance } = useAppearancePreferences();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.selected ? gt`Cancel selection` : gt`Select threads`}
      accessibilityState={{ selected: props.selected }}
      style={{ minHeight: 44, minWidth: 44, justifyContent: "center" }}
      className="active:opacity-70"
      onPress={props.onPress}
    >
      <Chip
        label={gt({ context: "verb, enters multi-select mode for threads" })`Select`}
        icon="checkmark.circle"
        selected={props.selected}
        glass
        colorScheme={themeAppearance}
      />
    </Pressable>
  );
}
