import { useGT } from "gt-react";
import { useEnvironmentThemeDefinitions } from "../hooks/useEnvironmentTheme";
import { VIBEBOSS_STYLE_THEMES } from "./index";

/** Match getThemeDefinition's precedence without putting web presets in the server cache. */
export function useVibeBossThemeLibrary() {
  const published = useEnvironmentThemeDefinitions();
  const gt = useGT();
  const labels: Record<string, string> = {
    "vb-sketchbook": gt`Sketchbook`,
    "vb-mecha": gt`Mecha`,
    "vb-salvage": gt`Salvage`,
  };
  return [
    ...VIBEBOSS_STYLE_THEMES.filter((style) => !published.some((p) => p.id === style.id)).map(
      (style) => ({ ...style, label: labels[style.id] ?? style.label }),
    ),
    ...published,
  ];
}
