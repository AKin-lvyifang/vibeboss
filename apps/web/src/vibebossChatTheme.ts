import { renameTheme } from "@t3tools/shared/themeFile";

import {
  getThemeDefinition,
  getStandardThemeColors,
  serializeThemeFile,
  themeIdFromName,
} from "./themePalette";
import { applyChatAppearance, type ChatAppearance } from "./vibebossChatAppearance";
import chatCss from "./vibebossChatAppearance.css?raw";

// A theme file has no access to the exporting device's settings or image store.
// Use the same declarations as the live preview, with the local photo omitted.
export function exportChatTheme(prefs: ChatAppearance, label: string) {
  const root = document.createElement("html");
  applyChatAppearance(root, {
    ...prefs,
    background: prefs.background === "image" ? "theme" : prefs.background,
    wallpaperId: null,
  });
  const base = getThemeDefinition(document.documentElement.dataset.themeId ?? "") ?? {
    id: themeIdFromName(label),
    label,
    appearance: "light" as const,
    colors: getStandardThemeColors("light"),
    variants: { dark: getStandardThemeColors("dark") },
  };
  // Activate the chosen rules on clients without these controls. A receiving
  // client's own explicit choices still win when its data attributes are set.
  const rules = chatCss.replaceAll(
    /\[(data-vb-[\w-]+)(?:="[^"]*")?\]/g,
    (selector, attribute: string) => (root.matches(selector) ? `:not([${attribute}])` : selector),
  );
  const overrides = root.hasAttributes() ? `:root { ${root.style.cssText} }\n${rules}` : "";
  const css =
    overrides && !base.css?.endsWith(overrides)
      ? [base.css, overrides].filter(Boolean).join("\n")
      : base.css;
  const theme = renameTheme({ ...base, ...(css ? { css } : {}), managed: false }, label.trim());
  const contents = serializeThemeFile(theme);
  const filename = theme.label.replaceAll(/[^\p{L}\p{N}\p{M} _-]+/gu, "-");
  return { filename: "VibeBoss-" + filename + ".json", contents };
}
