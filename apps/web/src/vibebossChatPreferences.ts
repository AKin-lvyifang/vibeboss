import { DEFAULT_CLIENT_SETTINGS, type ClientSettings } from "@t3tools/contracts/settings";
import { getClientSettings, persistClientSettingsUpdate } from "./hooks/useSettings";
import { removeChatWallpaper, storeChatWallpaper } from "./vibebossChatWallpaper";

export function updateChatTypography(change: Partial<ClientSettings["chatTypography"]>) {
  return persistClientSettingsUpdate((current) => ({
    ...current,
    chatTypography: { ...current.chatTypography, ...change },
  }));
}

export function setChatWallpaperIntensity(intensity: number) {
  return persistClientSettingsUpdate((current) => ({
    ...current,
    chatWallpaper: { ...current.chatWallpaper, intensity },
  }));
}

// Persist before deleting the previous photo. If another selection won the race,
// only discard the unused upload, never the active image.
export async function changeChatWallpaper(change: File | "remove" | "reset") {
  const prior = getClientSettings().chatWallpaper.id;
  const nextId = typeof change === "string" ? null : await storeChatWallpaper(change);
  let unused = nextId;
  try {
    let previous = prior;
    const saved = await persistClientSettingsUpdate((current) => {
      if (change === "reset") {
        previous = current.chatWallpaper.id;
        return {
          ...current,
          chatTypography: DEFAULT_CLIENT_SETTINGS.chatTypography,
          chatWallpaper: DEFAULT_CLIENT_SETTINGS.chatWallpaper,
        };
      }
      if (current.chatWallpaper.id !== prior) return current;
      return { ...current, chatWallpaper: { ...current.chatWallpaper, id: nextId } };
    });
    if (saved.chatWallpaper.id === nextId) unused = previous;
  } finally {
    if (unused) await removeChatWallpaper(unused);
  }
}
