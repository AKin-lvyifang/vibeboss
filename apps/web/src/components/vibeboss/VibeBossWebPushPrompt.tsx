import { useRouter } from "@tanstack/react-router";
import { useGT, useLocale } from "gt-react";
import { BellIcon, XIcon } from "lucide-react";
import { useEffect, useEffectEvent } from "react";

import {
  currentNotificationPermission,
  dismissWebPushPrompt,
  turnOnWebPush,
  useWebPushState,
} from "../../vibebossWebPush";
import {
  rememberPairReturnPath,
  sanitizeThreadReturnPath,
  shouldShowWebPushPrompt,
  WEB_PUSH_OPEN_MESSAGE,
} from "../../vibebossWebPush.logic";
import { Button } from "../ui/button";
import { useSidebarMobile } from "../ui/sidebar";
import { toastManager } from "../ui/toast";

/** One-time offer at the top of the phone thread list, only in the home screen app. */
export function VibeBossWebPushPrompt() {
  const gt = useGT();
  const locale = useLocale();
  const push = useWebPushState(locale);
  if (!shouldShowWebPushPrompt(push, currentNotificationPermission())) return null;

  return (
    <div className="mx-2 mt-1 mb-2 flex items-center gap-2.5 rounded-xl border bg-card py-1.5 ps-3.5 pe-1 text-card-foreground">
      <BellIcon className="size-5 shrink-0 text-muted-foreground" aria-hidden />
      <p className="min-w-0 flex-1 text-sm font-medium">{gt`Get notifications on your lock screen`}</p>
      <Button
        size="sm-touch"
        disabled={push.busy}
        onClick={() => {
          void turnOnWebPush(locale).then((status) => {
            if (status === "on") toastManager.add({ type: "success", title: gt`Turned on` });
          });
        }}
      >
        {gt({ context: "button, turns on phone notifications" })`Turn on`}
      </Button>
      <Button
        size="icon-xl"
        variant="ghost-muted"
        aria-label={gt({ context: "button, hides the notification offer" })`Close`}
        onClick={dismissWebPushPrompt}
      >
        <XIcon />
      </Button>
    </div>
  );
}

/** Runs with the thread path a tapped notification names, or null for the test notification. */
function useNotificationTap(onTap: (path: string | null) => void) {
  const handleTap = useEffectEvent(onTap);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens to the push service worker's messages.
  useEffect(() => {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    const onMessage = (event: MessageEvent) => {
      const data: unknown = event.data;
      if (typeof data !== "object" || data === null) return;
      const message = data as { type?: unknown; path?: unknown };
      if (message.type !== WEB_PUSH_OPEN_MESSAGE) return;
      handleTap(sanitizeThreadReturnPath(message.path));
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
  }, []);
}

/** Opens the thread a tapped notification names when the app was already open. */
export function VibeBossWebPushNavigator() {
  const router = useRouter();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  useNotificationTap((path) => {
    // The phone sidebar covers the thread it would open.
    if (isMobile) setOpenMobile(false);
    router.history.push(path ?? "/");
  });
  return null;
}

/** Keeps the tapped thread while the app waits on the pairing page, so pairing lands there. */
export function VibeBossWebPushPairTarget() {
  useNotificationTap((path) => {
    if (path) rememberPairReturnPath(path);
  });
  return null;
}
