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
    try {
      const result = await execute(command);
      setState(result);
      setFailed(false);
      return (
        result.phase !== "invalid" && result.phase !== "storage-error" && result.phase !== "blocked"
      );
    } catch {
      setFailed(true);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const endpoint =
    execute && !failed && !busy && state?.phase === "online"
      ? createAdvertisedEndpoint({
          id: "vibeboss-mobile",
          label: gt`VibeBoss HTTPS`,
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
  const [saveFailed, setSaveFailed] = useState(false);
  const edit = (next: boolean) => {
    setOpen(next);
    setToken("");
    setDomain(state?.domain ?? "");
    setSaveFailed(false);
  };
  const save = async () => {
    const ok = await send({
      action: "enable",
      domain,
      ...(token.trim() ? { token: token.trim() } : {}),
    });
    setToken("");
    if (ok) edit(false);
    else setSaveFailed(true);
  };
  const status = {
    off: gt`Off`,
    blocked: gt`Your organization does not allow remote access.`,
    starting: gt`Connecting…`,
    installing: gt`Installing cloudflared…`,
    online: gt`Online`,
    offline: gt`Offline. Check the domain and service URL in Cloudflare.`,
    "wrong-server": gt`This domain points to another computer. Check your Cloudflare route.`,
    "port-changed": gt`The local port changed. Update the service URL in Cloudflare, then save again.`,
    "storage-error": gt`Could not read or save the tunnel. Check your system keychain.`,
    "install-error": gt`Could not install cloudflared. Check the network or install it manually.`,
    "process-error": gt`The tunnel stopped. Check the token and try again.`,
    invalid: gt`Enter a domain and a tunnel token.`,
  };
  const message = failed
    ? gt`Could not load phone access.`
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
        title={gt`Advanced · Your Cloudflare tunnel`}
        control={
          <Button variant="outline" size="sm" disabled={busy || !state} onClick={() => edit(true)}>
            {state?.domain ? gt`Edit` : gt`Set up`}
          </Button>
        }
      />
      <Dialog open={open} onOpenChange={edit}>
        <DialogPopup className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              <T>Your Cloudflare tunnel</T>
            </DialogTitle>
            <DialogDescription>
              {gt`In Cloudflare, route your domain to ${{ origin: state?.localUrl ?? "" }}. VibeBoss runs the tunnel while this computer is on.`}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="space-y-4">
              <label className="block">
                <span className="mb-1.5 block text-sm">
                  <T>Public domain</T>
                </span>
                <Input
                  value={domain}
                  placeholder="phone.example.com"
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
                      ? gt`Leave blank to keep the saved token`
                      : gt`Paste only the token`
                  }
                  onChange={(event) => setToken(event.target.value)}
                />
              </label>
              <p className="text-xs text-muted-foreground">
                <T>
                  Cloudflare handles HTTPS traffic for this domain. Use a dedicated tunnel and only
                  pair devices you trust.
                </T>
              </p>
              {saveFailed ? (
                <p role="alert" className="text-sm text-destructive">
                  {failed
                    ? message
                    : gt`Check your domain, token and system keychain, then try again.`}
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
                  else setSaveFailed(true);
                }}
              >
                <T>Forget tunnel</T>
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
