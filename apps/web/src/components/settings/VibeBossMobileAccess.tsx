import { T, useGT } from "gt-react";
import { SmartphoneIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import type { MobileAccess } from "./VibeBossMobileAccessProvider";
import { VibeBossPhoneBadge } from "./VibeBossPhoneGuide";
import { VibeBossAccountSettings } from "./VibeBossAccountSettings";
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

export function VibeBossMobileAccess({
  access,
  pairing,
  children,
}: {
  access: MobileAccess;
  pairing: ReactNode;
  children: ReactNode;
}) {
  const { state, busy, failed, send, endpoint } = access;
  const gt = useGT();
  const searchable = useSearchableSetting();
  const phone = searchable("mobile-access");
  const customDomain =
    state?.customDomain ?? (state?.route === "free" ? "" : (state?.domain ?? ""));
  const custom = state?.route === "custom" || (!state?.route && !!customDomain);
  const eligible =
    state?.account &&
    ["active", "expiring", "trial"].includes(state.account.state) &&
    state.account.otherComputer === undefined;
  const chooseFree = () => void send({ action: "free" });
  const [open, setOpen] = useState(false);
  const [domain, setDomain] = useState("");
  const [token, setToken] = useState("");
  const [failedAction, setFailedAction] = useState<"save" | "delete" | null>(null);
  const edit = (next: boolean) => {
    setOpen(next);
    setToken("");
    setDomain(customDomain);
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
    "subscription-required": gt`Subscription or trial required`,
    "device-mismatch": gt`Linked to another computer`,
    "verification-failed": gt`Could not verify this connection.`,
    full: gt`All connections are in use. Retrying automatically…`,
    retrying: gt`Reconnecting…`,
    "pending-release": gt`Disconnecting…`,
    unconfigured: gt`Connection unavailable`,
    off: gt({ context: "phone access state" })`Off`,
    blocked: gt`Organization policy does not allow remote access. Contact an administrator about phone access.`,
    starting: gt`Connecting…`,
    installing: gt`Installing Cloudflare connector…`,
    online: gt`Online`,
    offline: !custom
      ? gt`Waiting for the public address to become available…`
      : gt`Could not reach this domain. Check the domain and service URL in Cloudflare.`,
    "wrong-server": gt`This domain points to another computer. Check the service URL in Cloudflare.`,
    "port-changed": gt`The local service URL changed. Update it in Cloudflare, then click “Edit” to save again.`,
    "storage-error": gt`Could not read or save phone access settings. Check system keychain access and try again.`,
    "install-error": gt`Could not install the Cloudflare connector. Check the network connection and try again.`,
    "process-error": !custom
      ? gt`Reconnecting…`
      : gt`Remote connection stopped. Click “Edit” to check the configuration and try again.`,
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
    <>
      {state?.account ? <VibeBossAccountSettings account={state.account} access={access} /> : null}
      <SettingsSection
        {...phone}
        inlineHeaderAction={access.showGuide}
        title={
          access.showGuide ? (
            <span className="flex flex-wrap items-center gap-x-1 gap-y-0.5 sm:gap-x-2">
              {phone.title}
              <VibeBossPhoneBadge placement="title" />
            </span>
          ) : (
            phone.title
          )
        }
        icon={
          <SmartphoneIcon
            className={access.showGuide ? "mt-1.5 size-4 shrink-0 self-start" : "size-4"}
          />
        }
        headerAction={
          <Switch
            aria-label={gt`Phone access`}
            checked={state?.enabled ?? false}
            disabled={
              !state ||
              busy ||
              (!state.enabled && (state.phase === "blocked" || (!custom && !eligible)))
            }
            onCheckedChange={(checked) => {
              if (!checked) void send({ action: "disable" });
              else if (custom) edit(true);
              else chooseFree();
            }}
          />
        }
      >
        <SettingsRow
          title={
            <span role="status">
              {custom ? gt`Your Cloudflare tunnel` : gt`VibeBoss connection`} · {message}
            </span>
          }
          description={
            <>
              {state?.domain ? (
                <span className="block break-all">{"https://" + state.domain}</span>
              ) : null}
              {gt`Cloudflare decrypts traffic before forwarding it to your computer.`}
            </>
          }
          control={
            <div className="flex flex-wrap items-center gap-2">
              {endpoint ? pairing : null}
              {custom ? (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy || !state}
                  onClick={chooseFree}
                >{gt`Use VibeBoss connection`}</Button>
              ) : null}
            </div>
          }
        />
        {children}
        <MobileAppSettingsRow />
        <SettingsRow
          title={gt`Advanced · Cloudflare tunnel`}
          control={
            <Button
              variant="outline"
              size="sm"
              disabled={busy || !state}
              onClick={() => edit(true)}
            >
              {customDomain ? gt`Edit` : gt`Configure`}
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
                      customDomain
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
              {customDomain || state?.phase === "storage-error" ? (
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
                  (!customDomain && !token.trim()) ||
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
    </>
  );
}
