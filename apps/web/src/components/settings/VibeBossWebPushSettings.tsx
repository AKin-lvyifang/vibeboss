import { useGT, useLocale } from "gt-react";
import { PlusSquareIcon, ShareIcon } from "lucide-react";
import { useState } from "react";

import {
  sendTestNotification,
  turnOffWebPush,
  turnOnWebPush,
  useWebPushState,
} from "../../vibebossWebPush";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPopup, DialogTitle } from "../ui/dialog";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function VibeBossWebPushSettings() {
  const gt = useGT();
  const locale = useLocale();
  const setting = useSearchableSetting();
  const push = useWebPushState(locale);
  const [guideOpen, setGuideOpen] = useState(false);

  if (push.surface === "hidden") return null;

  if (push.surface === "needs-install") {
    return (
      <>
        <SettingsRow
          {...setting("phone-notifications")}
          control={
            <Button variant="outline" size="sm-touch" onClick={() => setGuideOpen(true)}>
              {gt`Add to Home Screen`}
            </Button>
          }
        />
        <AddToHomeScreenSheet open={guideOpen} onOpenChange={setGuideOpen} />
      </>
    );
  }

  const on = push.status === "on";
  const description =
    push.status === "denied"
      ? gt`Turn it on in iPhone Settings → Notifications → VibeBoss.`
      : push.status === "failed"
        ? gt`Couldn't register this phone with your computer. Try again.`
        : undefined;

  const toggle = (checked: boolean) => {
    if (checked) {
      // Requests permission synchronously inside this click; iOS ignores it otherwise.
      void turnOnWebPush(locale).then((status) => {
        if (status === "on") toastManager.add({ type: "success", title: gt`Turned on` });
      });
      return;
    }
    void turnOffWebPush().then((result) => {
      toastManager.add(
        result === "off"
          ? { type: "success", title: gt`Turned off` }
          : result === "off-on-phone"
            ? {
                type: "warning",
                title: gt`Turned off on this phone. Your computer will stop sending after its next attempt.`,
              }
            : { type: "error", title: gt`Couldn't turn off phone notifications. Try again.` },
      );
    });
  };

  return (
    <>
      <SettingsRow
        {...setting("phone-notifications")}
        description={description}
        control={
          <Switch
            checked={on}
            disabled={push.busy || push.status === "checking"}
            onCheckedChange={toggle}
            aria-label={gt`Phone notifications`}
          />
        }
      />
      {on ? (
        <div className="px-1 py-0.5 text-primary">
          <Button
            variant="link"
            size="sm-touch"
            onClick={() => {
              void sendTestNotification().then((accepted) =>
                toastManager.add(
                  accepted
                    ? { type: "success", title: gt`Sent. Check your lock screen.` }
                    : { type: "error", title: gt`Couldn't send the test notification.` },
                ),
              );
            }}
          >
            {gt`Send test notification`}
          </Button>
        </div>
      ) : null}
    </>
  );
}

function AddToHomeScreenSheet({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const gt = useGT();
  const steps = [
    { key: "share", icon: <ShareIcon />, label: gt`Tap Safari's Share button` },
    { key: "add", icon: <PlusSquareIcon />, label: gt`Choose “Add to Home Screen”` },
    {
      key: "open",
      icon: <img src="/apple-touch-icon.png" alt="" className="size-10 rounded-xl" />,
      label: gt`Open VibeBoss from the Home Screen`,
    },
  ];
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup showCloseButton={false}>
        <div className="mx-auto mt-2.5 h-1.5 w-9 rounded-full bg-input sm:hidden" aria-hidden />
        <DialogHeader>
          <DialogTitle>{gt`Add to Home Screen`}</DialogTitle>
        </DialogHeader>
        <ol className="px-6">
          {steps.map((step) => (
            <li
              key={step.key}
              className="flex items-center gap-3.5 border-b py-3 text-sm last:border-b-0"
            >
              <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-accent text-info [&_svg]:size-5">
                {step.icon}
              </span>
              {step.label}
            </li>
          ))}
        </ol>
        <div className="px-6 pt-3 pb-safe">
          <div className="pb-8">
            <Button size="xl" className="w-full" onClick={() => onOpenChange(false)}>
              {gt`Got it`}
            </Button>
          </div>
        </div>
      </DialogPopup>
    </Dialog>
  );
}
