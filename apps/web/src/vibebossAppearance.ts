import * as Schema from "effect/Schema";
import {
  VibeBossHudStyle,
  VibeBossHudCorners,
  VibeBossHudMotion,
} from "@t3tools/contracts/vibebossHud";
import { themeColorToHex } from "@t3tools/shared/themeColors";
import { APP_THEME_VARIABLES } from "@t3tools/shared/themePalettes";
import { stylePalettes } from "./vibebossThemes/palettes";

import {
  readLocalStorageValue,
  useLocalStorage,
  writeLocalStorageValue,
} from "./hooks/useLocalStorage";

// index.html reads this key before the app loads, so keep the name and JSON encoding in sync.
const SPLASH_IMAGE_KEY = "vibeboss:splash-image";
const MASCOT_SIDE_KEY = "vibeboss:mascot-side";
const MASCOT_LIFT_KEY = "vibeboss:mascot-lift";

/** localStorage holds a few MB per site; a data URL is about a third larger than the file. */
export const SPLASH_IMAGE_MAX_BYTES = 2 * 1024 * 1024;

export const MASCOT_LIFT_MIN = 0;
export const MASCOT_LIFT_MAX = 48;
export const DEFAULT_MASCOT_LIFT = 32;

const MascotSide = Schema.Literals(["left", "right"]);
const SplashImage = Schema.NullOr(Schema.String);
export type MascotSide = typeof MascotSide.Type;

// The splash shows the image at most 240 px wide and the sidebar 96 px.
const MASCOT_IMAGE_MAX_EDGE = 480;
const MASCOT_IMAGE_SHRINK_FROM = 256 * 1024;

/**
 * Every device loads the mascot with the server's settings, so a large still image is scaled down
 * first. GIF and WebP stay as uploaded: redrawing would stop their animation.
 */
export async function shrinkMascotImage(dataUrl: string): Promise<string> {
  if (dataUrl.length < MASCOT_IMAGE_SHRINK_FROM || !/^data:image\/(?:png|jpeg);/.test(dataUrl)) {
    return dataUrl;
  }
  try {
    const image = new Image();
    image.src = dataUrl;
    await image.decode();
    const scale = Math.min(
      1,
      MASCOT_IMAGE_MAX_EDGE / Math.max(image.naturalWidth, image.naturalHeight),
    );
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext("2d");
    if (!context) return dataUrl;
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const shrunk = canvas.toDataURL("image/webp", 0.9);
    return shrunk.startsWith("data:image/webp") && shrunk.length < dataUrl.length
      ? shrunk
      : dataUrl;
  } catch {
    return dataUrl;
  }
}

export function useSplashImage() {
  return useLocalStorage(SPLASH_IMAGE_KEY, null, SplashImage);
}

/** Saves another device's image. One this browser has no room for still shows until it closes. */
export function saveSharedSplashImage(value: string | null) {
  writeLocalStorageValue(SPLASH_IMAGE_KEY, value, null, SplashImage, { keepRejected: true });
}

/** Whether the next launch will find this image, rather than one kept for this session only. */
export function isSplashImageStored(value: string | null): boolean {
  try {
    return (
      window.localStorage.getItem(SPLASH_IMAGE_KEY) ===
      (value === null ? null : JSON.stringify(value))
    );
  } catch {
    return false;
  }
}

export function useMascotSide() {
  return useLocalStorage<MascotSide, MascotSide>(MASCOT_SIDE_KEY, "right", MascotSide);
}

/** How far the sidebar mascot is pulled up, in pixels; higher shows more face, less hair. */
export function useMascotLift() {
  return useLocalStorage(MASCOT_LIFT_KEY, DEFAULT_MASCOT_LIFT, Schema.Number);
}

// The macOS menu-bar HUD. Its settings sit beside the mascot because the HUD shows the same image.
const HUD_ENABLED_KEY = "vibeboss:hud-enabled";
const HUD_DO_NOT_DISTURB_KEY = "vibeboss:hud-do-not-disturb";
const HUD_AVATAR_SHAPE_KEY = "vibeboss:hud-avatar-shape";
const HUD_AVATAR_CROP_KEY = "vibeboss:hud-avatar-crop";
export const DEFAULT_HUD_STYLE = "classic" as const;
const HUD_STYLE_KEY = "vibeboss:hud-style";
const HUD_CORNERS_KEY = "vibeboss:hud-corners";
const HUD_MOTION_KEY = "vibeboss:hud-motion";
const isHudStyle = Schema.is(VibeBossHudStyle);
const HudStylePreference = Schema.Union([Schema.Literal("theme"), VibeBossHudStyle]);
export const HUD_STORAGE_KEYS = [
  SPLASH_IMAGE_KEY,
  HUD_ENABLED_KEY,
  HUD_DO_NOT_DISTURB_KEY,
  HUD_AVATAR_SHAPE_KEY,
  HUD_AVATAR_CROP_KEY,
  HUD_STYLE_KEY,
  HUD_CORNERS_KEY,
  HUD_MOTION_KEY,
] as const;

export const HudAvatarShape = Schema.Literals(["square", "circle"]);
export type HudAvatarShape = typeof HudAvatarShape.Type;

/** The square of the mascot image the HUD shows. `centerX` and `size` are fractions of the image width, `centerY` of its height. */
export const HudAvatarCrop = Schema.Struct({
  centerX: Schema.Number,
  centerY: Schema.Number,
  size: Schema.Number,
});
export type HudAvatarCrop = typeof HudAvatarCrop.Type;
const StoredHudAvatarCrop = Schema.NullOr(HudAvatarCrop);

// The splash figure without its white sticker outline, which would glow on the black HUD.
export const DEFAULT_HUD_IMAGE_URL = "/vibeboss-hud-figure.webp";
/** The face of the default figure. An uploaded image starts from a centered square instead. */
export const DEFAULT_HUD_AVATAR_CROP: HudAvatarCrop = { centerX: 0.5, centerY: 0.275, size: 0.84 };
export const UPLOADED_HUD_AVATAR_CROP: HudAvatarCrop = { centerX: 0.5, centerY: 0.5, size: 1 };
export function avatarCropBounds(aspect: number) {
  const max = Math.min(1, aspect);
  return { min: Math.min(0.2, max), max };
}

/** Keeps the square inside an image whose height is `aspect` times its width. */
export function clampHudAvatarCrop(
  crop: HudAvatarCrop,
  aspect: number,
  minimum?: number,
): HudAvatarCrop {
  const { min, max } = avatarCropBounds(aspect);
  const size = Math.max(minimum ?? min, Math.min(crop.size, max));
  const halfX = size / 2;
  const halfY = size / (2 * aspect);
  return {
    size,
    centerX: Math.max(halfX, Math.min(1 - halfX, crop.centerX)),
    centerY: Math.max(halfY, Math.min(1 - halfY, crop.centerY)),
  };
}

export function useHudEnabled() {
  return useLocalStorage(HUD_ENABLED_KEY, true, Schema.Boolean);
}

export function useHudDoNotDisturb() {
  return useLocalStorage(HUD_DO_NOT_DISTURB_KEY, false, Schema.Boolean);
}

export function useHudAvatarShape() {
  return useLocalStorage<HudAvatarShape, HudAvatarShape>(
    HUD_AVATAR_SHAPE_KEY,
    "square",
    HudAvatarShape,
  );
}

/** `null` until the user moves the square, so the default follows whichever image is in use. */
export function useHudAvatarCrop() {
  return useLocalStorage(HUD_AVATAR_CROP_KEY, null, StoredHudAvatarCrop);
}

export function useHudStyle() {
  return useLocalStorage(HUD_STYLE_KEY, DEFAULT_HUD_STYLE, HudStylePreference);
}

export function useHudCorners() {
  return useLocalStorage(HUD_CORNERS_KEY, "auto", VibeBossHudCorners);
}

export function useHudMotion() {
  return useLocalStorage(HUD_MOTION_KEY, "theme", VibeBossHudMotion);
}

export const HUD_PREVIEW_EVENT = "vibeboss:preview-hud";

function currentStripStyle(root: HTMLElement) {
  const id = root.dataset.themeId;
  const active = id?.startsWith("vb-") ? id.slice(3) : undefined;
  if (isHudStyle(active)) return active;
  // A copy in the theme editor gets a new ID but keeps the original theme's CSS variables.
  const css = getComputedStyle(root);
  if (css.getPropertyValue("--sketch-ink")) return "sketchbook";
  if (css.getPropertyValue("--mech-rail")) return "mecha";
  if (css.getPropertyValue("--worn-seam")) return "salvage";
  return "classic";
}

function stripTheme(preference: typeof HudStylePreference.Type) {
  const root = document.documentElement;
  const id = root.dataset.themeId;
  if (preference === "classic" || (preference === "theme" && !id)) {
    return { style: "classic" as const, palette: undefined };
  }
  const dark = root.classList.contains("dark");
  const style = preference === "theme" ? currentStripStyle(root) : preference;
  const colors = preference === "theme" ? null : stylePalettes[preference][dark ? "dark" : "light"];
  const color = (role: "canvas" | "surface" | "text" | "accent" | "accentForeground") =>
    themeColorToHex(
      colors?.[role] ?? root.style.getPropertyValue(APP_THEME_VARIABLES[role]),
    )?.slice(0, 7);
  const canvas = color("canvas");
  const surface = color("surface");
  const text = color("text");
  const accent = color("accent");
  const accentForeground = color("accentForeground");
  const palette =
    canvas && surface && text && accent && accentForeground
      ? { dark, canvas, surface, text, accent, accentForeground }
      : undefined;
  return { style, palette } as const;
}

export function readHudAppearance() {
  const splashImage = readLocalStorageValue(SPLASH_IMAGE_KEY, null, SplashImage);
  const preference = readLocalStorageValue(HUD_STYLE_KEY, DEFAULT_HUD_STYLE, HudStylePreference);
  return {
    ...stripTheme(preference),
    corners: readLocalStorageValue(HUD_CORNERS_KEY, "auto", VibeBossHudCorners),
    motion: readLocalStorageValue(HUD_MOTION_KEY, "theme", VibeBossHudMotion),
    enabled: readLocalStorageValue(HUD_ENABLED_KEY, true, Schema.Boolean),
    doNotDisturb: readLocalStorageValue(HUD_DO_NOT_DISTURB_KEY, false, Schema.Boolean),
    shape: readLocalStorageValue<HudAvatarShape, HudAvatarShape>(
      HUD_AVATAR_SHAPE_KEY,
      "square",
      HudAvatarShape,
    ),
    image: splashImage ?? DEFAULT_HUD_IMAGE_URL,
    crop:
      readLocalStorageValue(HUD_AVATAR_CROP_KEY, null, StoredHudAvatarCrop) ??
      (splashImage === null ? DEFAULT_HUD_AVATAR_CROP : UPLOADED_HUD_AVATAR_CROP),
  };
}
