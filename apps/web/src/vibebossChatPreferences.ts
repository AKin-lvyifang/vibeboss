import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { getClientSettings, persistClientSettingsUpdate } from "./hooks/useSettings";
import { removeChatWallpaper, storeChatWallpaper } from "./vibebossChatWallpaper";

// Serialise the preference change with other client writes. Never delete the
// existing photo until the settings that replace it have actually been saved.
export async function changeChatWallpaper(change: File | "remove" | "reset") {
  const prior = getClientSettings().chatAppearance;
  const nextId = typeof change === "string" ? null : await storeChatWallpaper(change);
  let committed = false;
  try {
    const saved = await persistClientSettingsUpdate((current) => {
      const currentChat = current.chatAppearance;
      if (
        currentChat.wallpaperId !== prior.wallpaperId ||
        (nextId && currentChat.background !== prior.background)
      )
        return current;
      return {
        ...current,
        chatAppearance:
          change === "reset"
            ? DEFAULT_CLIENT_SETTINGS.chatAppearance
            : {
                ...currentChat,
                wallpaperId: nextId,
                background: nextId
                  ? "image"
                  : currentChat.background === "image"
                    ? "theme"
                    : currentChat.background,
              },
      };
    });
    committed = saved.chatAppearance.wallpaperId === nextId;
  } finally {
    const unused = committed ? prior.wallpaperId : nextId;
    if (unused) await removeChatWallpaper(unused);
  }
}
