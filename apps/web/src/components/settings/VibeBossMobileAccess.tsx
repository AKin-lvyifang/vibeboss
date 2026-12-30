import { useGT } from "gt-react";
import { SmartphoneIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import type { MobileAccess } from "./VibeBossMobileAccessProvider";
import { VibeBossPhoneBadge } from "./VibeBossPhoneGuide";
import { VibeBossAccountSettings } from "./VibeBossAccountSettings";
import { VibeBossTunnelDialog } from "./VibeBossTunnelDialog";
import { Button } from "../ui/button";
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
  const status = {
    "subscription-required": gt`Subscription or trial required`,
    "device-mismatch": gt`Linked to another computer`,
    "verification-failed": gt`This computer’s identity could not be confirmed. Sign out, sign in again, then turn on phone access. If it still fails, contact support@vibeboss.io.`,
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
              else if (custom) setOpen(true);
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
              onClick={() => setOpen(true)}
            >
              {customDomain ? gt`Edit` : gt`Configure`}
            </Button>
          }
        />
        <VibeBossTunnelDialog access={access} open={open} onOpenChange={setOpen} />
      </SettingsSection>
    </>
  );
}
