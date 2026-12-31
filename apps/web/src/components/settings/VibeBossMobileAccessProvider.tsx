import { deadlineStore } from "@t3tools/client-runtime/clock";
import type {
  VibeBossMobileAccessCommand,
  VibeBossMobileAccessState,
} from "@t3tools/contracts/vibebossMobileAccess";
import { createAdvertisedEndpoint } from "@t3tools/shared/advertisedEndpoint";
import { useGT } from "gt-react";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";

import { ensureLocalApi } from "../../localApi";
import { VIBEBOSS_ACCOUNT_CHANGED } from "../../vibebossNotices";

function useMobileAccessState() {
  const gt = useGT();
  const execute = window.desktopBridge?.mobileAccess;
  const [panel, setPanel] = useState<"unopened" | "visible" | "hidden">("unopened");
  const visible = panel === "visible";
  const loginStarted = useRef(false);
  const revision = useRef(0);
  const [state, setState] = useState<VibeBossMobileAccessState | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = state?.account?.state === "pending";
  const polling =
    (pending && panel !== "unopened") ||
    (visible &&
      (state?.enabled ||
        state?.phase === "pending-release" ||
        failed ||
        state?.account?.refreshing ||
        state?.account?.state === "trial"));
  const applyState = (next: VibeBossMobileAccessState) => {
    setState(next);
    const previous = state?.account;
    const account = next.account;
    if (
      previous?.state !== account?.state ||
      previous?.refreshing !== account?.refreshing ||
      previous?.problem !== account?.problem ||
      previous?.email !== account?.email
    ) {
      window.dispatchEvent(new Event(VIBEBOSS_ACCOUNT_CHANGED));
    }
  };

  // A late read from before a login or logout must not overwrite its result.
  const read = useEffectEvent((command: "refresh" | "status", notify = true) => {
    if (!execute || busy) return;
    const request = ++revision.current;
    return execute({ action: command })
      .then((next) => {
        if (revision.current !== request) return;
        if (notify) applyState(next);
        else setState(next);
        setFailed(false);
        if (next.account?.state !== "pending") loginStarted.current = false;
      })
      .catch(() => {
        if (revision.current === request) setFailed(true);
      });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Only closing Settings ends a login started here. The sidebar only reads status.
  useEffect(() => {
    if (!execute) return;
    void read("status");
    const changed = () => void read("status", false);
    window.addEventListener(VIBEBOSS_ACCOUNT_CHANGED, changed);
    return () => {
      window.removeEventListener(VIBEBOSS_ACCOUNT_CHANGED, changed);
      revision.current++;
      if (loginStarted.current) void execute({ action: "cancel-login" }).catch(() => undefined);
    };
  }, [execute]);

  const onShow = useEffectEvent(() => {
    if (!pending) void read("refresh");
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reconcile purchases and device changes made in the system browser.
  useEffect(() => {
    if (!visible || !execute) return;
    onShow();
    const check = () => void read("refresh");
    window.addEventListener("focus", check);
    window.addEventListener("online", check);
    return () => {
      window.removeEventListener("focus", check);
      window.removeEventListener("online", check);
    };
  }, [execute, visible]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the existing desktop status check alive while a login awaits browser confirmation.
  useEffect(() => {
    if (!execute || busy || !polling) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      await read("status");
      if (!stopped) timer = setTimeout(refresh, 3000);
    };
    timer = setTimeout(refresh, 3000);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [execute, busy, polling]);

  const send = async (command: VibeBossMobileAccessCommand) => {
    if (!execute || busy) return false;
    revision.current++;
    if (command.action === "login") loginStarted.current = true;
    setBusy(true);
    let result: VibeBossMobileAccessState;
    try {
      result = await execute(command);
      applyState(result);
      if (result.account?.state !== "pending") loginStarted.current = false;
      if (command.action === "login" && result.account?.authorizationUrl) {
        await ensureLocalApi().shell.openExternal(result.account.authorizationUrl);
      }
    } catch {
      setBusy(false);
      setFailed(true);
      return false;
    }
    setBusy(false);
    setFailed(false);
    return (
      result.phase !== "invalid" && result.phase !== "storage-error" && result.phase !== "blocked"
    );
  };
  const endsAt =
    visible &&
    !state?.enabled &&
    (state?.account?.state === "active" || state?.account?.state === "expiring")
      ? state.account.endsAt
      : undefined;
  const refreshOnExpiry = useEffectEvent(() => void send({ action: "refresh" }));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- With phone access off, no connector updates wake the page at subscription expiry.
  useEffect(() => {
    if (!execute || endsAt === undefined) return;
    return deadlineStore(endsAt).subscribe(refreshOnExpiry);
  }, [execute, endsAt]);
  const endpoint =
    visible && execute && !failed && !busy && state?.phase === "online" && state.domain.trim()
      ? createAdvertisedEndpoint({
          id: "vibeboss-mobile",
          label: gt`Phone access (Cloudflare)`,
          provider: { id: "vibeboss-mobile", kind: "tunnel", isAddon: true, label: gt`Cloudflare` },
          source: "desktop-addon",
          httpBaseUrl: "https://" + state.domain,
          reachability: "public",
          status: "available",
          isDefault: true,
        })
      : null;
  const showGuide =
    !!execute &&
    !failed &&
    state?.phase !== "storage-error" &&
    state?.account?.state === "signed-out" &&
    !state.account.refreshing &&
    state.account.problem !== "storage";
  return { available: !!execute, state, failed, busy, send, endpoint, showGuide, setPanel };
}

export type MobileAccess = ReturnType<typeof useMobileAccessState>;
const MobileAccessContext = createContext<MobileAccess | null>(null);
export const VibeBossPhoneGuideContext = createContext(false);

export function VibeBossMobileAccessProvider({ children }: { children: ReactNode }) {
  const access = useMobileAccessState();
  return (
    <MobileAccessContext value={access}>
      <VibeBossPhoneGuideContext value={access.showGuide}>{children}</VibeBossPhoneGuideContext>
    </MobileAccessContext>
  );
}

export function useMobileAccess(visible: boolean) {
  const access = useContext(MobileAccessContext);
  if (!access) throw new Error("Missing mobile access provider");
  const { setPanel } = access;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Only the local access panel needs live connector updates.
  useEffect(() => {
    if (!visible) return;
    setPanel("visible");
    return () => setPanel("hidden");
  }, [visible, setPanel]);
  return access;
}
