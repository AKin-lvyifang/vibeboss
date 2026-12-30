import type { SyncIssue } from "@t3tools/contracts/vibebossSync";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { T, useGT, useLocale, Var } from "gt-react";
import {
  ChevronRightIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  ExternalLinkIcon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { useLocalStorage } from "../../../hooks/useLocalStorage";
import { useNowMinute } from "../../../hooks/useNowMinute";
import { ensureLocalApi } from "../../../localApi";
import { cn } from "../../../lib/utils";
import type { MobileAccess } from "../../settings/VibeBossMobileAccessProvider";
import { Button } from "../../ui/button";
import { Switch } from "../../ui/switch";
import { includedDevices, isBusy, keepSyncing, syncBlocker, syncIssues } from "./syncState";
import { describeSync, issueText, listNames, stateText } from "./syncText";
import type { LoadedSync } from "./useSync";

const HOUR = 3_600_000;
const MERGE_SEEN_KEY = "vibeboss:sync-merge-seen:v1";

/** What gets the connection going again: the account's own actions, or the user's own tunnel. */
function LineActions(props: {
  readonly sync: LoadedSync;
  readonly issue: SyncIssue;
  readonly access: MobileAccess;
  readonly onTunnel: () => void;
}) {
  const gt = useGT();
  const { sync, issue, access, onTunnel } = props;
  const { reason } = issue;
  const open = (url: string) => void ensureLocalApi().shell.openExternal(url);
  const account = access.state?.account;
  const customDomain = access.state?.customDomain;
  const busy = access.busy || account?.refreshing === true;
  const { environmentId } = sync.state;
  const line = sync.state.devices.find((device) => device.environmentId === environmentId)?.line;
  const configured = line?.customConfigured ?? customDomain !== undefined;
  const switchTunnel =
    configured && customDomain ? (
      <Button
        size="sm"
        disabled={busy}
        onClick={() => void access.send({ action: "enable", domain: customDomain })}
      >
        {gt`Switch to your own tunnel`}
      </Button>
    ) : null;
  const tunnel = !access.available ? null : configured && line?.route !== "custom" ? (
    switchTunnel
  ) : (
    <Button size="sm" variant="outline" disabled={access.busy} onClick={onTunnel}>
      {gt`Use your own Cloudflare tunnel`}
    </Button>
  );
  const buy = (
    <Button size="sm" onClick={() => open("https://vibeboss.io/plans")}>
      {reason === "subscription_expired" ? gt`Renew` : gt`Subscribe`}
      <ExternalLinkIcon />
    </Button>
  );
  // A tunnel is set up on the computer it leads to, so another computer's can only be named here.
  const here = "environmentId" in issue && issue.environmentId === environmentId;
  if (reason === "switch_to_custom") return here ? switchTunnel : null;
  if (reason === "custom_tunnel_failed") {
    return here && access.available ? (
      <Button size="sm" variant="outline" disabled={access.busy} onClick={onTunnel}>
        {gt`Check configuration`}
      </Button>
    ) : null;
  }
  if (reason === "device_mismatch") {
    return (
      <>
        {tunnel}
        <Button size="sm" onClick={() => open("https://vibeboss.io/account")}>
          {gt`Change computer`}
          <ExternalLinkIcon />
        </Button>
      </>
    );
  }
  if (reason === "device_limit") return tunnel;
  if (
    reason !== "login_required" &&
    reason !== "subscription_required" &&
    reason !== "subscription_expired"
  ) {
    return null;
  }
  if (!access.available) {
    return (
      <>
        <span className="text-muted-foreground text-xs">
          {gt`Sign in or start a trial in the VibeBoss desktop app.`}
        </span>
        {reason === "login_required" ? null : buy}
      </>
    );
  }
  if (account?.state === "pending") {
    return (
      <>
        <span className="text-muted-foreground text-xs" role="status">
          {gt`Confirm this code in your browser`}{" "}
          <span className="font-mono text-foreground text-sm">{account.code}</span>
        </span>
        <Button
          size="sm"
          variant="outline"
          disabled={access.busy}
          onClick={() => void access.send({ action: "cancel-login" })}
        >
          <T>Cancel</T>
        </Button>
      </>
    );
  }
  if (reason === "login_required" || account?.state === "signed-out") {
    return (
      <>
        {tunnel}
        <Button size="sm" disabled={busy} onClick={() => void access.send({ action: "login" })}>
          {gt`Sign in to VibeBoss`}
        </Button>
      </>
    );
  }
  const canStart = line?.canStartTrial ?? account?.canStart === true;
  return (
    <>
      {tunnel}
      {canStart && reason === "subscription_required" ? (
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => void access.send({ action: "trial" })}
        >{gt`Start trial`}</Button>
      ) : null}
      {buy}
    </>
  );
}

function Notice(props: {
  readonly icon: ReactNode;
  readonly children: ReactNode;
  readonly action?: ReactNode;
}) {
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-border/50 border-t px-3 py-2.5 sm:px-4"
    >
      <span className="flex min-w-0 flex-1 basis-56 items-start gap-2 text-sm leading-relaxed">
        <span className="flex h-5.5 items-center">{props.icon}</span>
        <span className="min-w-0 wrap-anywhere">{props.children}</span>
      </span>
      {props.action === undefined ? null : (
        <span className="ms-auto flex flex-wrap items-center justify-end gap-1 empty:hidden">
          {props.action}
        </span>
      )}
    </div>
  );
}

function OtherIssues(props: {
  readonly sync: LoadedSync;
  readonly access: MobileAccess;
  readonly onTunnel: () => void;
  readonly onSkills: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const navigate = useNavigate();
  const { state, catalog } = props.sync;
  const blocker = syncBlocker(state);
  const others = syncIssues(state).filter((issue) => issue !== blocker);
  const members = others.flatMap((issue) =>
    issue.reason === "member_unconfigured" && issue.environmentId === state.environmentId
      ? [`@${issue.name}`]
      : [],
  );
  const skills = others.filter((issue) => issue.reason === "skill_too_large");
  const rest = others.filter(
    (issue) =>
      issue.reason !== "member_unconfigured" &&
      issue.reason !== "skill_too_large" &&
      !(issue.reason === "waiting_online" && blocker?.reason === "waiting_online"),
  );
  const [skill] = skills;
  const alert = <CircleAlertIcon aria-hidden className="size-4 text-warning-foreground" />;
  return (
    <>
      {members.length > 0 ? (
        <Notice
          icon={<UsersIcon aria-hidden className="size-4 text-warning-foreground" />}
          action={
            <Button
              size="xs"
              variant="ghost"
              aria-label={gt`Set agents in Roles & rules`}
              onClick={() => void navigate({ to: "/agents" })}
            >
              <span className="inline-flex items-center gap-1 text-primary">
                {gt`Roles & rules`}
                <ChevronRightIcon className="size-3.5" />
              </span>
            </Button>
          }
        >
          <T>
            New member{" "}
            <Var>
              <b className="font-medium">{listNames(locale, members)}</b>
            </Var>{" "}
            has no agent set yet.
          </T>
        </Notice>
      ) : null}
      {skill === undefined ? null : (
        <Notice
          icon={alert}
          action={
            <Button size="xs" variant="ghost" onClick={props.onSkills}>
              {gt`Choose skills`}
              <ChevronRightIcon />
            </Button>
          }
        >
          {skills.length === 1
            ? issueText(gt, state, catalog, skill)
            : gt`${{ count: skills.length }} skills are too large and are not synced.`}
        </Notice>
      )}
      {rest.map((issue) => (
        <Notice
          key={JSON.stringify(issue)}
          icon={alert}
          action={
            <LineActions
              sync={props.sync}
              issue={issue}
              access={props.access}
              onTunnel={props.onTunnel}
            />
          }
        >
          {issueText(gt, state, catalog, issue)}
        </Notice>
      ))}
    </>
  );
}

function MergeResult(props: { readonly sync: LoadedSync; readonly onHistory: () => void }) {
  const gt = useGT();
  const { state } = props.sync;
  const [seen, setSeen] = useLocalStorage(MERGE_SEEN_KEY, "", Schema.String);
  const merge = state.lastMerge;
  if (merge === null || merge.mergeId === seen || !state.enabled || isBusy(state)) return null;
  return (
    <Notice
      icon={<CircleCheckIcon aria-hidden className="size-4 text-success" />}
      action={
        <>
          <Button size="xs" variant="ghost" onClick={props.onHistory}>
            {gt`View history`}
            <ChevronRightIcon />
          </Button>
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt`Dismiss`}
            onClick={() => setSeen(merge.mergeId)}
          >
            <XIcon />
          </Button>
        </>
      }
    >
      {gt`Merge finished: ${{ added: merge.added }} added, ${{ replaced: merge.replaced }} replaced, ${{ skipped: merge.skipped }} skipped, ${{ conflicts: merge.conflicts }} changed on both sides.`}
    </Notice>
  );
}

/** Whether the group syncs, why not, and the switch for all of it. */
export function SyncBar(props: {
  readonly sync: LoadedSync;
  readonly access: MobileAccess;
  readonly onStart: () => void;
  readonly onStop: () => void;
  readonly onTunnel: () => void;
  readonly onHistory: () => void;
  readonly onSkills: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const { sync } = props;
  const { state, catalog } = sync;
  const blocker = syncBlocker(state);
  const progress = state.enabled ? state.progress : null;
  const paused =
    state.enabled &&
    !keepSyncing(state, state.devices) &&
    (state.phase === "paused" || state.phase === "disconnected" || blocker !== null);
  const trialEnd = includedDevices(state).find(
    (device) => device.line?.account === "trial" && device.line.endsAt !== undefined,
  )?.line?.endsAt;
  const cannotStart = !state.enabled && (blocker !== null || state.devices.length < 2);
  return (
    <div data-sync-bar="">
      <div className="relative flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 px-3 py-3 sm:px-4">
        {progress === null || progress.total === 0 ? null : (
          <div
            role="progressbar"
            aria-label={gt`Auto sync`}
            aria-valuemin={0}
            aria-valuemax={progress.total}
            aria-valuenow={progress.completed}
            className="absolute inset-x-0 -top-px h-0.5 overflow-hidden"
          >
            <div
              className="h-full bg-success transition-[width] duration-300"
              style={{ width: `${(100 * progress.completed) / progress.total}%` }}
            />
          </div>
        )}
        <div className="min-w-0 flex-1 basis-40">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
            <h3 className="font-semibold text-sm">{gt`Auto sync`}</h3>
            <span
              role="status"
              className={cn(
                "text-xs",
                paused || cannotStart
                  ? "text-warning-foreground"
                  : state.enabled
                    ? "text-success-foreground"
                    : "text-muted-foreground",
              )}
            >
              {stateText(gt, state, blocker)}
            </span>
            {progress === null || progress.total === 0 ? null : (
              <span className="text-muted-foreground text-xs tabular-nums">
                {progress.completed}/{progress.total}
              </span>
            )}
            {state.limit === null ? null : (
              <span className="text-muted-foreground text-xs tabular-nums">
                {gt`VibeBoss connection · ${{ count: state.count }}/${{ limit: state.limit }} computers`}
              </span>
            )}
            {trialEnd === undefined || trialEnd <= now ? null : (
              <span className="text-muted-foreground text-xs">
                {gt`Trial · ${{ hours: Math.ceil((trialEnd - now) / HOUR) }} h left`}
              </span>
            )}
          </div>
          <p className="mt-1 wrap-anywhere text-muted-foreground text-xs leading-relaxed">
            {describeSync(gt, locale, state, catalog, blocker)}
          </p>
        </div>
        <div className="ms-auto flex flex-wrap items-center justify-end gap-2">
          {blocker === null ? null : (
            <LineActions
              sync={sync}
              issue={blocker}
              access={props.access}
              onTunnel={props.onTunnel}
            />
          )}
          <Switch
            aria-label={gt`Auto sync`}
            checked={state.enabled}
            disabled={sync.locked || cannotStart}
            onCheckedChange={(checked) => (checked ? props.onStart() : props.onStop())}
          />
        </div>
      </div>
      <MergeResult sync={sync} onHistory={props.onHistory} />
      {state.enabled ? (
        <OtherIssues
          sync={sync}
          access={props.access}
          onTunnel={props.onTunnel}
          onSkills={props.onSkills}
        />
      ) : null}
    </div>
  );
}
