import { T, useGT } from "gt-react";
import { UploadIcon } from "lucide-react";
import { useRef, useState } from "react";
import { changeChatWallpaper, setChatWallpaperIntensity } from "../../vibebossChatPreferences";
import { WALLPAPER_FILE_TYPES } from "../../vibebossChatWallpaper";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings } from "./useScopedSettings";
import { VibeBossChatIntensity } from "./VibeBossChatIntensity";

export function VibeBossChatWallpaperRow() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const { id, intensity } = useScopedSettings((settings) => settings.chatWallpaper);
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const showError = (description: string) => {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: gt`Could not update background photo`,
        description,
      }),
    );
  };
  const changeImage = async (change: File | "remove") => {
    setBusy(true);
    try {
      await changeChatWallpaper(change);
    } catch {
      showError(change === "remove" ? gt`Try again.` : gt`Choose a JPEG, PNG or WebP up to 10 MB.`);
    }
    setBusy(false);
  };
  return (
    <SettingsRow
      {...setting("vibeboss-chat-background")}
      description={gt`Replaces the theme background on this device. JPEG, PNG or WebP up to 10 MB.`}
      control={
        <div className="flex flex-wrap items-center gap-2">
          <input
            hidden
            ref={input}
            type="file"
            accept={WALLPAPER_FILE_TYPES.join(",")}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file) void changeImage(file);
            }}
          />
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => input.current?.click()}
          >
            <UploadIcon />
            {id ? gt`Replace photo` : gt`Choose photo`}
          </Button>
          {id ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => void changeImage("remove")}
            >
              <T>Remove photo</T>
            </Button>
          ) : null}
        </div>
      }
    >
      {id ? (
        <>
          <VibeBossChatIntensity
            value={intensity}
            onChange={(value) => {
              void setChatWallpaperIntensity(value).catch(() => showError(gt`Try again.`));
            }}
          />
          <p data-vb-wallpaper-warning="" className="text-xs text-warning-foreground">
            <T>Photo unavailable here. Choose another photo or use the theme background.</T>
          </p>
        </>
      ) : null}
    </SettingsRow>
  );
}
