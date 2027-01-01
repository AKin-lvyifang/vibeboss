import type { ThemeAppearance, ThemeColors } from "@t3tools/shared/themePalettes";
import { getDefaultThemeColors } from "@t3tools/shared/themeColors";

type Pigments = {
  canvas: string;
  paper: string;
  panel: string;
  ink: string;
  quiet: string;
  edge: string;
  accent: string;
  onAccent: string;
  hover: string;
  selection: string;
  bubble: string;
  code: string;
};

function palette(mode: ThemeAppearance, p: Pigments): ThemeColors {
  return {
    ...getDefaultThemeColors(mode),
    canvas: p.canvas,
    chrome: p.canvas,
    toolbar: p.paper,
    toolbarForeground: p.ink,
    toolbarBorder: p.edge,
    toolbarControl: p.code,
    toolbarControlForeground: p.ink,
    toolbarControlHover: p.hover,
    surface: p.paper,
    surfaceRaised: p.paper,
    surfaceOverlay: p.paper,
    text: p.ink,
    textMuted: p.quiet,
    border: p.edge,
    input: p.edge,
    focus: p.accent,
    accent: p.accent,
    accentForeground: p.onAccent,
    secondary: p.code,
    secondaryForeground: p.ink,
    muted: p.panel,
    mutedForeground: p.quiet,
    placeholder: p.quiet,
    secondaryLabel: p.quiet,
    iconMuted: p.quiet,
    accentSurface: p.hover,
    accentSurfaceForeground: p.ink,
    messageSurface: p.bubble,
    messageForeground: p.ink,
    messageAction: p.accent,
    messageActionForeground: p.onAccent,
    messageActionHover: p.accent,
    codeBackground: p.code,
    codeForeground: p.ink,
    sidebar: p.panel,
    sidebarForeground: p.ink,
    sidebarMutedForeground: p.quiet,
    sidebarControlSurface: p.paper,
    sidebarRowHover: p.hover,
    sidebarRowActive: p.selection,
    sidebarRowSelected: p.selection,
    sidebarBorder: p.edge,
    terminalBackground: p.code,
    terminalForeground: p.ink,
    terminalCursor: p.accent,
    terminalSelection: p.selection,
    terminalScrollbar: p.edge,
    terminalScrollbarHover: p.quiet,
  };
}

export const stylePalettes = {
  sketchbook: {
    light: palette("light", {
      canvas: "#fffdf4",
      paper: "#fffef9",
      panel: "#f4f1e4",
      ink: "#283447",
      quiet: "#596371",
      edge: "#c5c6b8",
      accent: "#2459ae",
      onAccent: "#ffffff",
      hover: "#e5ebdf",
      selection: "#ffe590",
      bubble: "#fff0b3",
      code: "#edf2ef",
    }),
    dark: palette("dark", {
      canvas: "#1d2735",
      paper: "#263449",
      panel: "#192332",
      ink: "#f6efd9",
      quiet: "#b1bdc9",
      edge: "#536274",
      accent: "#9bc5ff",
      onAccent: "#132e52",
      hover: "#344359",
      selection: "#51462e",
      bubble: "#53482e",
      code: "#17212f",
    }),
  },
  mecha: {
    light: palette("light", {
      canvas: "#edf4f8",
      paper: "#fbfdff",
      panel: "#dae6ee",
      ink: "#142d43",
      quiet: "#455d70",
      edge: "#9eb5c5",
      accent: "#006785",
      onAccent: "#ffffff",
      hover: "#c9e2ef",
      selection: "#abd9eb",
      bubble: "#d0e9f4",
      code: "#e2edf4",
    }),
    dark: palette("dark", {
      canvas: "#0d1824",
      paper: "#162839",
      panel: "#101e2d",
      ink: "#d9ecf7",
      quiet: "#9eb7cb",
      edge: "#314c61",
      accent: "#63ddf8",
      onAccent: "#062431",
      hover: "#20374b",
      selection: "#184259",
      bubble: "#183649",
      code: "#0b1520",
    }),
  },
  salvage: {
    light: palette("light", {
      canvas: "#f4efe5",
      paper: "#fff9ec",
      panel: "#e6dfd0",
      ink: "#372e29",
      quiet: "#61574d",
      edge: "#b6a48d",
      accent: "#a83b14",
      onAccent: "#ffffff",
      hover: "#e4d3bc",
      selection: "#f5c99c",
      bubble: "#f6dcc0",
      code: "#ebe5d7",
    }),
    dark: palette("dark", {
      canvas: "#201f1d",
      paper: "#2c2a26",
      panel: "#191a19",
      ink: "#f2eadc",
      quiet: "#b9ad9c",
      edge: "#5a5044",
      accent: "#ff995c",
      onAccent: "#281508",
      hover: "#3d3830",
      selection: "#55351f",
      bubble: "#493223",
      code: "#191917",
    }),
  },
};
