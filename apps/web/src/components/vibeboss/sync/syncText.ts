import type {
  SyncCatalog,
  SyncHistory,
  SyncIssue,
  SyncState,
} from "@t3tools/contracts/vibebossSync";
import type { useGT } from "gt-react";

import { formatBytes } from "../../../lib/formatBytes";
import {
  deviceLabel,
  includedDevices,
  isMerging,
  type SyncControlState,
  type SyncDevice,
} from "./syncState";

export type GT = ReturnType<typeof useGT>;
type HistoryEntry = SyncHistory["entries"][number];

export const listNames = (locale: string, names: ReadonlyArray<string>) =>
  new Intl.ListFormat(locale, { type: "conjunction" })
    .formatToParts(names)
    .map((part) => (part.type === "literal" && part.value === "和" ? " 和 " : part.value))
    .join("");

export function issueText(
  gt: GT,
  state: SyncState,
  catalog: SyncCatalog | null,
  issue: SyncIssue,
): string {
  if (issue.reason === "device_limit") {
    return gt`The VibeBoss connection syncs up to ${{ limit: issue.limit }} computers. ${{ count: issue.count }} are selected. Disconnect one, or use your own Cloudflare tunnel.`;
  }
  const device = deviceLabel(state, issue.environmentId);
  const skillName = (id: string) =>
    catalog?.skills.find((skill) => skill.skillId === id)?.name ?? id;
  switch (issue.reason) {
    case "skill_too_large":
      return gt`Skill “${{ skill: skillName(issue.skillId) }}” is ${{ size: formatBytes(issue.sizeBytes) }}, over the ${{ limit: formatBytes(issue.limitBytes) }} limit, and is not synced.`;
    case "pitfall_limit":
      return gt`Pitfall memory on ${{ device }} is full at ${{ limit: issue.limit }} entries. ${{ count: issue.overflow }} more are kept in the sync history.`;
    case "member_unconfigured":
      return gt`New member @${{ name: issue.name }} has no agent set yet.`;
    default:
  }
  const item =
    issue.pairId !== undefined
      ? (state.pairs.find((pair) => pair.pairId === issue.pairId)?.title ?? issue.pairId)
      : issue.skillId !== undefined
        ? skillName(issue.skillId)
        : null;
  switch (issue.reason) {
    case "waiting_online":
      return state.enabled
        ? gt`Waiting for ${{ device }} to come online. Changes are recorded and sent once it is back.`
        : gt`Waiting for ${{ device }} to come online.`;
    case "login_required":
      return gt`Auto sync over the VibeBoss connection needs you to sign in.`;
    case "subscription_required":
      return gt`Auto sync needs a VibeBoss subscription or a valid trial pass.`;
    case "subscription_expired":
      return state.enabled
        ? gt`Your VibeBoss subscription has expired. Files stay on every environment, and sync continues once you renew.`
        : gt`Your VibeBoss subscription has expired. Files stay on every environment. Renew to turn on sync.`;
    case "permission_denied":
      return gt`The link with ${{ device }} does not have full access. Link it again with full access.`;
    case "update_required":
      return gt`VibeBoss on ${{ device }} is too old to sync. Update it to continue.`;
    case "policy_disabled":
      return gt`Organization policy on ${{ device }} does not allow sync. Contact an administrator.`;
    case "relink_required":
      return gt`The link with ${{ device }} no longer works. Link it again to continue.`;
    case "line_offline":
      return gt`The VibeBoss connection on ${{ device }} is offline. Sync continues once it is back.`;
    case "custom_tunnel_failed":
      return gt`Could not reach ${{ device }} through its Cloudflare tunnel. Check the configuration.`;
    case "switch_to_custom":
      return gt`The VibeBoss connection is offline. ${{ device }} already has its own Cloudflare tunnel you can use instead.`;
    case "device_mismatch":
      return gt`Your VibeBoss connection is linked to another computer, not ${{ device }}.`;
    case "folder_missing":
      return item === null
        ? gt`A synced folder is missing on ${{ device }}. It is paused, and nothing is deleted elsewhere.`
        : gt`The folder of “${{ item }}” is missing on ${{ device }}. It is paused, and nothing is deleted elsewhere.`;
    case "read_failed":
      return item === null
        ? gt`Could not read files on ${{ device }}. Check their permissions.`
        : gt`Could not read “${{ item }}” on ${{ device }}. Check the file permissions.`;
    case "backup_failed":
      return gt`Could not back up ${{ device }}, so nothing was merged. Check its free disk space.`;
    case "write_failed":
      return item === null
        ? gt`Could not write files on ${{ device }}. Check its free disk space and file permissions.`
        : gt`Could not write “${{ item }}” on ${{ device }}. Check its free disk space and file permissions.`;
    case "rules_pending":
      return gt`Rules were synced to ${{ device }} but are not written to its agents yet. It retries automatically.`;
    case "agent_missing":
      return gt`${{ device }} does not have every agent installed. Skills of the missing ones are skipped.`;
    case "identity_mismatch":
      return gt`Could not confirm that this is ${{ device }}. Link it again to continue.`;
  }
}

export function stateText(gt: GT, state: SyncState, blocker: SyncIssue | null): string {
  if (!state.enabled) {
    if (blocker?.reason === "login_required") return gt`Sign-in required`;
    if (blocker?.reason === "subscription_required") return gt`Subscription or trial required`;
    return gt({ context: "auto sync is turned off" })`Off`;
  }
  if (blocker !== null) return gt({ context: "auto sync waits and continues later" })`Paused`;
  switch (state.phase) {
    case "off":
      return gt({ context: "auto sync is turned off" })`Off`;
    case "checking":
      return gt({ context: "auto sync looks for changes" })`Checking…`;
    case "backing_up":
      return gt({ context: "auto sync saves copies before merging" })`Backing up…`;
    case "initial_merge":
      return gt`First merge in progress`;
    case "rejoining":
      return gt`Merging again`;
    case "catching_up":
      return gt`Sending missed changes…`;
    case "syncing":
      return gt({ context: "auto sync is copying a change" })`Syncing…`;
    case "synced":
      return gt({ context: "auto sync has nothing left to copy" })`Synced`;
    case "disconnected":
    case "paused":
      return gt({ context: "auto sync waits and continues later" })`Paused`;
  }
}

export function describeSync(
  gt: GT,
  locale: string,
  state: SyncState,
  catalog: SyncCatalog | null,
  blocker: SyncIssue | null,
): string {
  if (state.devices.length < 2) return gt`Link another machine on the map first.`;
  if (blocker !== null) return issueText(gt, state, catalog, blocker);
  if (!state.enabled) return gt`Syncs both ways through environment tunnels, including deletions.`;
  if (state.phase === "backing_up") return gt`Backing up the files on every environment.`;
  if (isMerging(state.phase)) return gt`Backed up. Merging the files from every environment.`;
  if (state.phase === "catching_up") return gt`Sending the changes made while sync was paused.`;
  const inside = includedDevices(state);
  if (inside.length < 2) return gt`Connect at least two environments to continue.`;
  if (state.phase === "paused") return gt`Sync is paused. Files stay on every environment.`;
  const out = state.devices.filter((device) => !device.included).map((device) => device.label);
  return out.length === 0
    ? gt`${{ count: inside.length }} environments connected. Edits and deletions sync in real time.`
    : gt`${{ count: inside.length }} environments connected. ${{ names: listNames(locale, out) }} disconnected from sync.`;
}

export function controlText(gt: GT, control: SyncControlState): string {
  switch (control) {
    case "out":
      return gt`Connect sync`;
    case "paused":
      return gt({ context: "auto sync waits and continues later" })`Paused`;
    case "merging":
      return gt({ context: "auto sync joins the files of two computers" })`Merging`;
    case "catching_up":
      return gt({ context: "auto sync sends changes made while paused" })`Catching up`;
    case "checking":
      return gt({ context: "auto sync looks for changes" })`Checking`;
    case "syncing":
      return gt({ context: "auto sync is copying a change" })`Syncing`;
    case "synced":
      return gt({ context: "auto sync has nothing left to copy" })`Synced`;
  }
}

/** What leaving does to the computers that stay. */
export function leaveText(
  gt: GT,
  locale: string,
  state: SyncState,
  leaving: ReadonlyArray<SyncDevice>,
): string {
  if (leaving.length > 1) {
    return gt`Both environments stop syncing. Files stay on every environment, and full access and delegated tasks are not affected. Connecting again backs up and merges first, then syncs in real time.`;
  }
  const staying = includedDevices(state).filter((device) => !leaving.includes(device));
  const names = listNames(
    locale,
    staying.map((device) => device.label),
  );
  if (staying.length < 2) {
    return gt`Only one environment is left, so auto sync pauses. Files stay on every environment, and full access and delegated tasks are not affected. Connecting again backs up and merges first, then syncs in real time.`;
  }
  return state.phase === "paused"
    ? gt`${{ names }} keep their sync settings. Files stay on every environment, and full access and delegated tasks are not affected. Connecting again backs up and merges first, then syncs in real time.`
    : gt`${{ names }} keep syncing. Files stay on every environment, and full access and delegated tasks are not affected. Connecting again backs up and merges first, then syncs in real time.`;
}

export function historyTitle(
  gt: GT,
  state: SyncState,
  catalog: SyncCatalog | null,
  entry: HistoryEntry,
): string {
  const { item, title } = entry;
  if (item === undefined) {
    switch (entry.action) {
      case "joined":
      case "disconnected":
        return title ?? deviceLabel(state, entry.source);
      case "merged":
        return title ?? gt`Merge`;
      default:
        return title ?? gt`Auto sync`;
    }
  }
  switch (item.kind) {
    case "personalMemory":
      return gt`Personal memory`;
    case "leadRules":
      return gt`Lead rules`;
    case "commonRules":
      return gt`Global rules / Shared rules`;
    case "globalRules":
      return gt`Global rules / ${{ agent: item.agent }}`;
    case "member":
      return gt`Roles / ${{ name: title ?? item.memberId }}`;
    case "pitfall":
      return title === undefined ? gt`Pitfall memory` : gt`Pitfall memory / ${{ name: title }}`;
    case "projectMemory":
      return `${
        title ?? state.pairs.find((pair) => pair.pairId === item.pairId)?.title ?? item.pairId
      } / ${item.path}`;
    case "skill": {
      const name =
        title ?? catalog?.skills.find((skill) => skill.skillId === item.skillId)?.name ?? "";
      return gt`Skills / ${{ name: name === "" ? item.path : `${name} / ${item.path}` }}`;
    }
  }
}

export function historyDetail(
  gt: GT,
  state: SyncState,
  catalog: SyncCatalog | null,
  entry: HistoryEntry,
): string {
  const device = deviceLabel(state, entry.source);
  if (entry.issue !== undefined) return issueText(gt, state, catalog, entry.issue);
  switch (entry.action) {
    case "enabled":
      return gt`Turned on. Original files were backed up.`;
    case "disabled":
      return gt`Turned off. Original files stay.`;
    case "joined":
      return gt`Connected to sync`;
    case "disconnected":
      return gt`Disconnected from sync. Original files stay.`;
    case "merged":
      return entry.item === undefined
        ? gt`Original files were backed up and merged`
        : gt`Merged what each environment had`;
    case "caught_up":
      return gt`Sent the changes made while sync was paused`;
    case "created":
      return gt`Added on ${{ device }}`;
    case "updated":
      return gt`Changed on ${{ device }}`;
    case "deleted":
      return gt`Deleted on ${{ device }}`;
    case "conflict":
      return gt`Changed on both sides. The newer version was kept.`;
    case "restored":
      return gt`Restored. The version it replaced was kept.`;
    case "skipped":
      return gt`Skipped`;
  }
}
