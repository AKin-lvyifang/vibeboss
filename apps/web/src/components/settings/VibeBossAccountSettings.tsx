import type { VibeBossAccountView } from "@t3tools/contracts/vibebossMobileAccess";
import { T, useGT } from "gt-react";
import { CircleUserIcon, ExternalLinkIcon, RefreshCwIcon } from "lucide-react";
import { useClientSettings } from "../../hooks/useSettings";
import { ensureLocalApi } from "../../localApi";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import type { MobileAccess } from "./VibeBossMobileAccessProvider";
import { VibeBossAccountProfile } from "./VibeBossAccountProfile";
import { VibeBossSignInOffer } from "./VibeBossPhoneGuide";

export function VibeBossAccountSettings({
  account,
  access,
}: {
  account: VibeBossAccountView;
  access: MobileAccess;
}) {
  const gt = useGT();
  const searchable = useSearchableSetting();
  const { busy, send } = access;
  const timestampFormat = useClientSettings((c) => c.timestampFormat);
  const date = (at: number) => formatDateTimeTimestamp(new Date(at).toISOString(), timestampFormat);
  const signedOut = account.state === "signed-out";
  const pending = account.state === "pending";
  const lifetime = account.state === "active" && account.endsAt === undefined;
  const minutes = account.remainingMinutes ?? 0;
  const label = {
    "signed-out": gt`Sign in to use the VibeBoss connection.`,
    pending: gt`Confirm this code in your browser`,
    unknown: account.refreshing ? gt`Checking subscription…` : gt`Subscription unavailable`,
    none: gt`No subscription`,
    trial:
      minutes < 60
        ? gt`Trial · ${{ minutes }} min left`
        : gt`Trial · ${{ hours: Math.ceil(minutes / 60) }} h left`,
    active: lifetime ? gt`Lifetime` : gt`Subscribed`,
    expiring: gt`Expiring soon`,
    expired: gt`Expired`,
  }[account.state];
  const problem =
    account.problem &&
    {
      offline: gt`Could not refresh. Check your connection.`,
      authorization: gt`Sign-in didn’t finish. Try again.`,
      "session-expired": gt`Your session has expired. Please sign in again.`,
      storage: gt`Check system keychain access and try again.`,
      trial: gt`Could not confirm the trial. Refresh to check.`,
    }[account.problem];
  const signIn = (
    <Button
      size={access.showGuide ? "sm-multiline" : "sm"}
      disabled={busy || account.refreshing}
      onClick={() => void send({ action: "login" })}
    >{gt`Sign in to VibeBoss`}</Button>
  );
  const open = (url: string) => void ensureLocalApi().shell.openExternal(url);
  return (
    <SettingsSection
      {...searchable("vibeboss-account")}
      icon={<CircleUserIcon className="size-4" />}
      headerAction={
        !signedOut && !pending ? (
          <>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={gt`Refresh`}
              disabled={busy || account.refreshing}
              onClick={() => void send({ action: "refresh" })}
            >
              <RefreshCwIcon />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => void send({ action: "logout" })}
            >{gt`Sign out`}</Button>
          </>
        ) : null
      }
    >
      {access.showGuide ? (
        <VibeBossSignInOffer problem={problem}>{signIn}</VibeBossSignInOffer>
      ) : signedOut || pending ? (
        <SettingsRow
          title={label}
          description={
            <span role="status" className="grid gap-1">
              {pending ? (
                <span className="font-mono text-sm text-foreground">{account.code}</span>
              ) : null}
              {problem ? <span className="text-destructive">{problem}</span> : null}
            </span>
          }
          control={
            signedOut ? (
              signIn
            ) : (
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => void send({ action: "cancel-login" })}
              >
                <T>Cancel</T>
              </Button>
            )
          }
        />
      ) : (
        <VibeBossAccountProfile
          key={account.email}
          profile={account.profile}
          email={account.email}
          status={account.endsAt === undefined ? label : label + " · " + date(account.endsAt)}
          busy={busy}
        >
          <div className="col-span-full mt-3 flex flex-wrap items-center justify-between gap-2 empty:hidden">
            <div className="grid gap-1 text-xs text-muted-foreground empty:hidden">
              {account.nextStartsAt !== undefined ? (
                <span>{gt`Starts ${{ date: date(account.nextStartsAt) }}`}</span>
              ) : null}
              {account.tickets !== undefined && !lifetime ? (
                <span>{gt`24-hour trial passes left: ${{ count: account.tickets }}`}</span>
              ) : null}
              {account.otherComputer !== undefined ? (
                <span>{gt`Linked to ${{ name: account.otherComputer }}`}</span>
              ) : null}
              {problem ? <span className="text-destructive">{problem}</span> : null}
            </div>
            <div className="ms-auto flex flex-wrap gap-2 empty:hidden">
              {account.otherComputer !== undefined ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => open("https://vibeboss.io/account")}
                >
                  {gt`Change computer`}
                  <ExternalLinkIcon />
                </Button>
              ) : account.canStart ? (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy || account.refreshing}
                  onClick={() => void send({ action: "trial" })}
                >{gt`Start trial`}</Button>
              ) : null}
              {!lifetime && account.state !== "unknown" ? (
                <Button
                  size="sm"
                  variant={account.state === "active" ? "outline" : "default"}
                  onClick={() => open("https://vibeboss.io/plans")}
                >
                  {account.state === "trial" || account.state === "none"
                    ? gt`Subscribe`
                    : gt`Renew`}
                  <ExternalLinkIcon />
                </Button>
              ) : null}
            </div>
          </div>
        </VibeBossAccountProfile>
      )}
    </SettingsSection>
  );
}
