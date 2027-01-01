import { DEFAULT_CLIENT_SETTINGS, type ClientSettings } from "@t3tools/contracts/settings";
import { ThemeChatStyle } from "@t3tools/contracts/vibebossChatAppearance";
import * as Schema from "effect/Schema";
import { appearanceFontStack } from "./appearanceFonts";
import { readChatWallpaper } from "./vibebossChatWallpaper";
import "./vibebossChatAppearance.css";

export const DEFAULT_THEME_CHAT_STYLE = Schema.decodeSync(ThemeChatStyle)({});
let themeStyle = DEFAULT_THEME_CHAT_STYLE;
let typography = DEFAULT_CLIENT_SETTINGS.chatTypography;
let wallpaper = DEFAULT_CLIENT_SETTINGS.chatWallpaper;

export function setThemeChatStyle(next: ThemeChatStyle | undefined) {
  themeStyle = next ?? DEFAULT_THEME_CHAT_STYLE;
  paint();
}

export function setChatPreferences(
  settings: Pick<ClientSettings, "chatTypography" | "chatWallpaper">,
) {
  typography = settings.chatTypography;
  wallpaper = settings.chatWallpaper;
  paint();
}

export function getThemeChatMotion() {
  return themeStyle.motion;
}

function applyEmphasis(
  root: HTMLElement,
  p: ThemeChatStyle,
  part: "bold" | "italic" | "underline",
) {
  const mode = p[part];
  const color = p[`${part}Color`] ?? (mode === "marker" ? "#f8c243" : "var(--primary)");
  const prefix = "--vb-" + part;
  root.toggleAttribute("data-vb-" + part, mode !== "theme");
  root.style.setProperty(
    prefix + "-fill",
    mode === "theme"
      ? ""
      : mode === "marker"
        ? `linear-gradient(177deg, transparent 53%, color-mix(in srgb, ${color} var(--vb-marker-opacity, 53%), transparent) 54% 91%, transparent 92%)`
        : "none",
  );
  root.style.setProperty(
    prefix + "-line",
    mode === "theme"
      ? ""
      : mode === "marker" || mode === "plain"
        ? "none"
        : `underline ${mode} ${color} 0.1em`,
  );
}

type Wallpaper = { id: string; url?: string };
const wallpapers = new WeakMap<HTMLElement, Wallpaper>();

async function applyWallpaper(root: HTMLElement, id: string | null) {
  const prior = wallpapers.get(root);
  if ((prior?.id ?? null) === id) return;
  if (prior?.url) URL.revokeObjectURL(prior.url);
  root.style.removeProperty("--vb-chat-image");
  delete root.dataset.vbWallpaper;
  wallpapers.delete(root);
  if (!id) return;
  const next: Wallpaper = { id };
  wallpapers.set(root, next);
  const image = await readChatWallpaper(id).catch(() => null);
  // A slow read must never repaint a photo the user just replaced or removed.
  if (wallpapers.get(root) !== next) return;
  if (!image) {
    root.dataset.vbWallpaper = "missing";
    return;
  }
  next.url = URL.createObjectURL(image);
  root.style.setProperty("--vb-chat-image", 'url("' + next.url + '")');
  root.dataset.vbWallpaper = "ready";
}

function paint() {
  const root = document.documentElement;
  const { background, intensity, border, borderWidth, radius } = themeStyle;
  const fontFamily = typography.fontFamily.trim() || themeStyle.fontFamily;
  const fontSize = typography.fontSize ?? themeStyle.fontSize;
  const lineSpacing = typography.lineSpacing ?? themeStyle.lineSpacing;
  const { dataset, style } = root;

  if (background === "theme") delete dataset.vbBackground;
  else dataset.vbBackground = background;
  style.setProperty("--vb-chat-intensity", background === "theme" ? "" : intensity + "%");
  style.setProperty("--vb-photo-intensity", wallpaper.id ? wallpaper.intensity + "%" : "");
  void applyWallpaper(root, wallpaper.id);

  if (border === "theme") delete dataset.vbBorder;
  else dataset.vbBorder = border;
  style.setProperty("--vb-chat-stroke", border === "theme" ? "" : borderWidth + "px " + border);

  root.toggleAttribute("data-vb-radius", radius !== null);
  style.setProperty("--vb-chat-radius", radius === null ? "" : radius + "px");
  root.toggleAttribute("data-vb-font", Boolean(fontFamily.trim()));
  style.setProperty(
    "--vb-chat-font",
    fontFamily.trim() ? appearanceFontStack(fontFamily, "var(--font-sans)") : "",
  );
  root.toggleAttribute("data-vb-size", fontSize !== null);
  style.setProperty("--vb-chat-size", fontSize === null ? "" : fontSize + "px");
  if (lineSpacing === "default") delete dataset.vbSpacing;
  else dataset.vbSpacing = lineSpacing;
  if (themeStyle.motion === "theme") delete dataset.vbMotion;
  else dataset.vbMotion = themeStyle.motion;
  if (themeStyle.notification === "theme") delete dataset.vbNotification;
  else dataset.vbNotification = themeStyle.notification;
  root.toggleAttribute("data-vb-bubble", themeStyle.bubbleColor !== null);
  style.setProperty("--vb-bubble-tint", themeStyle.bubbleColor ?? "");
  root.toggleAttribute("data-vb-weight", themeStyle.boldWeight !== null);
  style.setProperty("--vb-weight", themeStyle.boldWeight?.toString() ?? "");
  applyEmphasis(root, themeStyle, "bold");
  applyEmphasis(root, themeStyle, "italic");
  applyEmphasis(root, themeStyle, "underline");
}
