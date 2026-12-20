import { msg } from "gt-react";
import { toastManager } from "./components/ui/toast";
import { getClientSettings } from "./hooks/useSettings";
import { m } from "./i18n/messages";
import { ensureLocalApi } from "./localApi";
import { formatDateTimeTimestamp } from "./timestampFormat";

export function startSubscriptionReminder() {
  const execute = window.desktopBridge?.mobileAccess;
  if (!execute) return;
  let shown: number | undefined;
  const renew = async () => {
    const controller = new AbortController();
    const refresh = () => {
      if (document.visibilityState !== "visible") return;
      controller.abort();
      void execute({ action: "refresh" }).catch(() => undefined);
    };
    window.addEventListener("focus", refresh, { signal: controller.signal });
    document.addEventListener("visibilitychange", refresh, { signal: controller.signal });
    try {
      await ensureLocalApi().shell.openExternal("https://vibeboss.io/plans");
    } catch {
      controller.abort();
    }
  };
  const check = async () => {
    if (document.visibilityState !== "visible") return;
    const state = await execute({ action: "status" }).catch(() => undefined);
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
      title: m(msg("KevinHarness connection")) + " · " + m(msg("Expiring soon")),
      description: formatDateTimeTimestamp(
        new Date(info.endsAt).toISOString(),
        getClientSettings().timestampFormat,
      ),
      actionProps: {
        children: m(msg("Renew")),
        onClick: renew,
      },
    });
  };
  // Routine reminder checks only read the desktop snapshot.
  window.setTimeout(check, 10000);
  window.setInterval(check, 30 * 60_000);
  document.addEventListener("visibilitychange", check);
}
