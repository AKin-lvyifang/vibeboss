import type { ClientSettings } from "@t3tools/contracts/settings";
import { appearanceFontStack } from "./appearanceFonts";
import { readChatWallpaper } from "./vibebossChatWallpaper";
import "./vibebossChatAppearance.css";

export type ChatAppearance = ClientSettings["chatAppearance"];

function applyEmphasis(
  root: HTMLElement,
  p: ChatAppearance,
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

export function applyChatAppearance(root: HTMLElement, preferences: ChatAppearance) {
  const { background, intensity, border, borderWidth, radius, fontFamily, fontSize, lineSpacing } =
    preferences;
  const { dataset, style } = root;

  if (background === "theme") delete dataset.vbBackground;
  else dataset.vbBackground = background;
  style.setProperty("--vb-chat-intensity", background === "theme" ? "" : intensity + "%");
  void applyWallpaper(root, background === "image" ? preferences.wallpaperId : null);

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
  if (preferences.motion === "theme") delete dataset.vbMotion;
  else dataset.vbMotion = preferences.motion;
  if (preferences.notification === "theme") delete dataset.vbNotification;
  else dataset.vbNotification = preferences.notification;
  root.toggleAttribute("data-vb-bubble", preferences.bubbleColor !== null);
  style.setProperty("--vb-bubble-tint", preferences.bubbleColor ?? "");
  root.toggleAttribute("data-vb-weight", preferences.boldWeight !== null);
  style.setProperty("--vb-weight", preferences.boldWeight?.toString() ?? "");
  applyEmphasis(root, preferences, "bold");
  applyEmphasis(root, preferences, "italic");
  applyEmphasis(root, preferences, "underline");
}
