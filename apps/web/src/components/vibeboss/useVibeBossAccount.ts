import type { VibeBossAccountView } from "@t3tools/contracts/vibebossMobileAccess";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { isLocalEnvironmentDisabled } from "../../localEnvironment";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { VIBEBOSS_ACCOUNT_CHANGED } from "../../vibebossNotices";

export function hasLocalAccount() {
  return !!window.desktopBridge?.mobileAccess && !isLocalEnvironmentDisabled();
}

export function useOpenVibeBossAccount() {
  const navigate = useNavigate();
  const machine = usePrimaryEnvironmentId();
  return () =>
    void navigate({
      to: "/settings/access",
      search: { machine: machine ?? undefined },
      hash: "vibeboss-account",
    });
}

export function useVibeBossAccount() {
  const execute = window.desktopBridge?.mobileAccess;
  const [account, setAccount] = useState<VibeBossAccountView | null>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Desktop broadcasts invalidations, never the account data itself.
  useEffect(() => {
    if (!execute) return;
    let revision = 0;
    const read = async () => {
      const request = ++revision;
      const state = await execute({ action: "status" }).catch(() => null);
      if (request === revision) setAccount(state?.account ?? null);
    };
    void read();
    window.addEventListener(VIBEBOSS_ACCOUNT_CHANGED, read);
    return () => {
      revision++;
      window.removeEventListener(VIBEBOSS_ACCOUNT_CHANGED, read);
    };
  }, [execute]);
  return execute ? account : null;
}
