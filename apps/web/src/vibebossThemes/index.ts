import type { ThemeDefinition } from "@t3tools/shared/themePalettes";
import { stylePalettes } from "./palettes";
import sketchbook from "./sketchbook.css?raw";
import mecha from "./mecha.css?raw";
import salvage from "./salvage.css?raw";
import questions from "./questions.css?raw";
import "./artwork.css";

// These presets rely on the web/desktop CSS surfaces. Native clients share the
// palette-only catalog and must not advertise a style they cannot render.
function style(key: keyof typeof stylePalettes, label: string, css: string): ThemeDefinition {
  const { light, dark } = stylePalettes[key];
  return {
    id: "vb-" + key,
    label,
    appearance: "light",
    colors: light,
    variants: { dark },
    css: css + "\n" + questions,
  };
}

export const VIBEBOSS_STYLE_THEMES = [
  style("sketchbook", "Sketchbook", sketchbook),
  style("mecha", "Mecha", mecha),
  style("salvage", "Salvage", salvage),
];
