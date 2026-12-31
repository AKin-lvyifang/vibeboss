import { T, useGT } from "gt-react";
import { DownloadIcon } from "lucide-react";
import { useState } from "react";
import type { ChatAppearance } from "../../vibebossChatAppearance";
import { exportChatTheme } from "../../vibebossChatTheme";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { downloadThemeFile } from "./ThemeSettings";

export function VibeBossChatThemeExport({
  prefs,
  disabled,
}: {
  prefs: ChatAppearance;
  disabled: boolean;
}) {
  const gt = useGT();
  const [name, setName] = useState(gt`My chat theme`);
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const save = () => {
    try {
      const file = exportChatTheme(prefs, name);
      downloadThemeFile(file.filename, file.contents);
      setOpen(false);
    } catch {
      setFailed(true);
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setFailed(false);
      }}
    >
      <DialogTrigger render={<Button disabled={disabled} size="sm" variant="outline" />}>
        <DownloadIcon />
        <T>Export as theme</T>
      </DialogTrigger>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            <T>Export as theme</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              On another device, open Settings → Appearance → Add theme and choose this file. Photos
              and menu bar strip settings stay on this device.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <label className="grid gap-2 text-sm">
            <T>Theme name</T>
            <Input
              value={name}
              maxLength={48}
              onChange={(event) => {
                setName(event.currentTarget.value);
                setFailed(false);
              }}
            />
          </label>
          {failed ? (
            <p role="alert" className="text-sm text-destructive">
              <T>Could not export this theme. Try a different name or a smaller theme.</T>
            </p>
          ) : null}
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>
            <T>Cancel</T>
          </DialogClose>
          <Button disabled={!name.trim() || disabled} onClick={save}>
            <T>Export theme file</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
