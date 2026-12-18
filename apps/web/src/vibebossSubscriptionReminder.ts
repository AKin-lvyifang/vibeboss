import { msg } from "gt-react";
import { toastManager } from "./components/ui/toast";
import { getClientSettings } from "./hooks/useSettings";
import { m } from "./i18n/messages";
import { ensureLocalApi } from "./localApi";
import { formatDateTimeTimestamp } from "./timestampFormat";

export function startSubscriptionReminder() {
  const read = window.desktopBridge?.mobileAccess;
  if (!read) return;
  let shown: number | undefined;
  const check = async () => {
    if (document.visibilityState !== "visible") return;
    const state = await read({ action: "status" }).catch(() => undefined);
    const info = state?.account;
    if (
      info?.state !== "expiring" ||
      !info.endsAt ||
      info.endsAt === shown ||
      info.problem ||
      info.refreshing
    )
      return;
    shown = info.endsAt;
    toastManager.add({
      type: "warning",
      title: m(msg("VibeBoss connection")) + " · " + m(msg("Expiring soon")),
      description: formatDateTimeTimestamp(
        new Date(info.endsAt).toISOString(),
        getClientSettings().timestampFormat,
      ),
      actionProps: {
        children: m(msg("Renew")),
        onClick: () => void ensureLocalApi().shell.openExternal("https://vibeboss.io/plans"),
      },
    });
  };
  // Only read the desktop snapshot. The desktop owns all network refreshes.
  window.setTimeout(check, 10000);
  window.setInterval(check, 30 * 60_000);
  document.addEventListener("visibilitychange", check);
}
