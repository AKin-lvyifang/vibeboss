import type { VibeBossMobileAccessCommand, VibeBossMobileAccessState } from "@t3tools/contracts";
import { createAdvertisedEndpoint } from "@t3tools/shared/advertisedEndpoint";
import { T, useGT } from "gt-react";
import { SmartphoneIcon } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { MobileAppSettingsRow } from "./MobileAppSettingsRow";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function useMobileAccess(visible: boolean) {
  const gt = useGT();
  const execute = visible ? window.desktopBridge?.mobileAccess : undefined;
  const [state, setState] = useState<VibeBossMobileAccessState | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const polling = state?.enabled || failed;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The desktop supervises the connector even with settings closed.
  useEffect(() => {
    if (!execute || busy) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      try {
        const next = await execute({ action: "status" });
        if (stopped) return;
        setState(next);
        setFailed(false);
      } catch {
        if (!stopped) setFailed(true);
      }
      if (!stopped && polling) timer = setTimeout(refresh, 3000);
    };
    void refresh();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [execute, busy, polling]);

  const send = async (command: VibeBossMobileAccessCommand) => {
    if (!execute || busy) return false;
    setBusy(true);
    let result: VibeBossMobileAccessState;
    try {
      result = await execute(command);
    } catch {
      setBusy(false);
      setFailed(true);
      return false;
    }
    setBusy(false);
    setState(result);
    setFailed(false);
    return (
      result.phase !== "invalid" && result.phase !== "storage-error" && result.phase !== "blocked"
    );
  };
  const endpoint =
    execute && !failed && !busy && state?.phase === "online"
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
  return { available: !!execute, state, failed, busy, send, endpoint };
}

export function VibeBossMobileAccess({
  access,
  pairing,
  children,
}: {
  access: ReturnType<typeof useMobileAccess>;
  pairing: ReactNode;
  children: ReactNode;
}) {
  const { state, busy, failed, send, endpoint } = access;
  const gt = useGT();
  const searchable = useSearchableSetting();
  const [open, setOpen] = useState(false);
  const [domain, setDomain] = useState("");
  const [token, setToken] = useState("");
  const [failedAction, setFailedAction] = useState<"save" | "delete" | null>(null);
  const edit = (next: boolean) => {
    setOpen(next);
    setToken("");
    setDomain(state?.domain ?? "");
    setFailedAction(null);
  };
  const save = async () => {
    const ok = await send({
      action: "enable",
      domain,
      ...(token.trim() ? { token: token.trim() } : {}),
    });
    setToken("");
    if (ok) edit(false);
    else setFailedAction("save");
  };
  const status = {
    off: gt({ context: "phone access state" })`Off`,
    blocked: gt`Organization policy does not allow remote access. Contact an administrator about phone access.`,
    starting: gt`Connecting…`,
    installing: gt`Installing Cloudflare connector…`,
    online: gt`Online`,
    offline: gt`Could not reach this domain. Check the domain and service URL in Cloudflare.`,
    "wrong-server": gt`This domain points to another computer. Check the service URL in Cloudflare.`,
    "port-changed": gt`The local service URL changed. Update it in Cloudflare, then click “Edit” to save again.`,
    "storage-error": gt`Could not read or save phone access settings. Check system keychain access and try again.`,
    "install-error": gt`Could not install the Cloudflare connector. Check the network connection and try again.`,
    "process-error": gt`Remote connection stopped. Click “Edit” to check the configuration and try again.`,
    invalid: state?.domain
      ? gt`Connection settings are invalid. Click “Edit” to update them.`
      : gt`Connection settings are invalid. Click “Configure” to enter them again.`,
  };
  const message = failed
    ? gt`Could not load phone access status. Try again later.`
    : state
      ? status[state.phase]
      : gt`Loading…`;
  return (
    <SettingsSection
      {...searchable("mobile-access")}
      icon={<SmartphoneIcon className="size-4" />}
      headerAction={
        <Switch
          aria-label={gt`Phone access`}
          checked={state?.enabled ?? false}
          disabled={!state || busy || (state.phase === "blocked" && !state.enabled)}
          onCheckedChange={(checked) => {
            if (checked) edit(true);
            else void send({ action: "disable" });
          }}
        />
      }
    >
      <SettingsRow
        title={<span role="status">{message}</span>}
        description={state?.domain ? "https://" + state.domain : undefined}
        control={endpoint ? pairing : null}
      />
      {children}
      <MobileAppSettingsRow />
      <SettingsRow
        title={gt`Advanced · Cloudflare tunnel`}
        control={
          <Button variant="outline" size="sm" disabled={busy || !state} onClick={() => edit(true)}>
            {state?.domain ? gt`Edit` : gt`Configure`}
          </Button>
        }
      />
      <Dialog open={open} onOpenChange={edit}>
        <DialogPopup className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              <T>Cloudflare tunnel</T>
            </DialogTitle>
            <DialogDescription>
              {gt`In Cloudflare, set the domain’s service URL to ${{ origin: state?.localUrl ?? "" }}. While this computer is on, keep VibeBoss running to connect the tunnel automatically.`}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="space-y-4">
              <label className="block">
                <span className="mb-1.5 block text-sm">
                  <T>Domain</T>
                </span>
                <Input
                  value={domain}
                  placeholder={gt`e.g. phone.example.com`}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => setDomain(event.target.value)}
                />
              </label>
              <label className="block">
                <span className="mb-1.5 block text-sm">
                  <T>Tunnel token</T>
                </span>
                <Input
                  type="password"
                  autoComplete="new-password"
                  value={token}
                  placeholder={
                    state?.domain
                      ? gt`Leave blank to keep saved token`
                      : gt`Paste token only (no command)`
                  }
                  onChange={(event) => setToken(event.target.value)}
                />
              </label>
              <p className="text-xs text-muted-foreground">
                <T>Traffic passes through Cloudflare. Use a dedicated tunnel.</T>
              </p>
              {failedAction ? (
                <p role="alert" className="text-sm text-destructive">
                  {failedAction === "delete"
                    ? gt`Could not delete the configuration. Check file permissions on this computer and try again.`
                    : state?.phase === "blocked"
                      ? status.blocked
                      : gt`Could not save tunnel settings. Check the domain, token, and system keychain, then try again.`}
                </p>
              ) : null}
            </div>
          </DialogPanel>
          <DialogFooter>
            {state?.domain || state?.phase === "storage-error" ? (
              <Button
                variant="destructive-outline"
                size="sm"
                disabled={busy}
                onClick={async () => {
                  if (await send({ action: "forget" })) edit(false);
                  else setFailedAction("delete");
                }}
              >
                <T>Delete configuration</T>
              </Button>
            ) : null}
            <Button variant="outline" size="sm" disabled={busy} onClick={() => edit(false)}>
              <T>Cancel</T>
            </Button>
            <Button
              size="sm"
              disabled={
                busy ||
                !domain.trim() ||
                (!state?.domain && !token.trim()) ||
                !state?.localUrl ||
                state?.phase === "blocked"
              }
              onClick={() => void save()}
            >
              <T>Save and connect</T>
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </SettingsSection>
  );
}
