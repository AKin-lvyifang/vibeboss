import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SyncIssue, SyncState } from "@t3tools/contracts/vibebossSync";
import { describe, expect, it } from "vite-plus/test";

import {
  joinProblem,
  keepSyncing,
  startingDevices,
  type SyncDevice,
  syncBlocker,
  syncIssues,
} from "./syncState";
import { describeSync, type GT, leaveText, stateText } from "./syncText";

/** English as written in the source. */
const fill = (parts: TemplateStringsArray, ...values: ReadonlyArray<object>) =>
  String.raw({ raw: parts }, ...values.map((value) => Object.values(value).join()));
const gt = ((first: TemplateStringsArray | object, ...values: ReadonlyArray<object>) =>
  Array.isArray(first)
    ? fill(first as unknown as TemplateStringsArray, ...values)
    : fill) as unknown as GT;

const [here, peer, third] = ["here", "peer", "third"].map((id) => EnvironmentId.make(id)) as [
  EnvironmentId,
  EnvironmentId,
  EnvironmentId,
];

function group(over: Partial<SyncState>, problem?: SyncIssue, included = false): SyncState {
  const device = (environmentId: EnvironmentId): SyncState["devices"][number] => ({
    environmentId,
    label: environmentId,
    included: true,
    online: true,
    phase: "synced",
    issues: [],
  });
  return {
    version: "1",
    environmentId: here,
    historyVersion: "1",
    catalogVersion: "1",
    phase: "off",
    enabled: false,
    devices: [
      device(here),
      device(peer),
      ...(problem === undefined
        ? []
        : [{ ...device(third), included, online: false, issues: [problem] }]),
    ],
    links: [],
    count: 2,
    limit: null,
    issues: problem === undefined ? [] : [problem],
    selection: {
      personalMemory: true,
      pitfallMemory: true,
      leadRules: true,
      globalRules: true,
      members: true,
      skills: true,
      excludedSkillIds: [],
    },
    pairs: [],
    progress: null,
    lastMerge: null,
    ...over,
  };
}
const started = (state: SyncState) => startingDevices(state).map((device) => device.environmentId);

describe("one computer's problem", () => {
  it.each(
    (["update_required", "permission_denied", "waiting_online"] as const).flatMap((reason) => [
      { reason, included: false },
      { reason, included: true },
    ]),
  )("$reason leaves the others free to start (in the group: $included)", (example) => {
    const { reason, included } = example;
    const state = group({}, { reason, environmentId: third }, included);
    expect(syncBlocker(state)).toBeNull();
    expect(started(state)).toEqual([here, peer]);
    expect(joinProblem(state.devices[2]!)?.reason).toBe(reason);
  });

  it("lets two computers keep syncing while the third is offline", () => {
    const issue: SyncIssue = { reason: "waiting_online", environmentId: third };
    const state = group({ enabled: true, phase: "paused" }, issue, true);
    const [own, other, offline] = state.devices as [SyncDevice, SyncDevice, SyncDevice];
    expect(keepSyncing(state, state.devices)).toBe(true);
    expect(stateText(gt, state, issue)).toBe("Synced");
    expect(describeSync(gt, "en", state, null, issue)).toBe(
      "Waiting for third to come online. Changes are recorded and sent once it is back. The other environments keep syncing.",
    );
    expect(leaveText(gt, "en", state, [offline])).toContain("here and peer keep syncing.");
    expect(leaveText(gt, "en", state, [other])).toContain("keep their sync settings.");

    const alone = { ...state, devices: [own, offline] };
    expect(stateText(gt, alone, issue)).toBe("Paused");
    expect(describeSync(gt, "en", alone, null, issue)).not.toContain("keep syncing");
  });

  it("is not the group's while it stands outside", () => {
    const issue: SyncIssue = { reason: "update_required", environmentId: third };
    const running = { enabled: true, phase: "paused" } as const;
    expect(syncIssues(group(running, issue))).toEqual([]);
    expect(syncBlocker(group(running, issue))).toBeNull();
    expect(syncBlocker(group(running, issue, true))).toEqual(issue);
  });

  it("is why sync cannot start when nobody else is left", () => {
    const issue: SyncIssue = { reason: "update_required", environmentId: third };
    const state = group({}, issue);
    const pair = { ...state, devices: state.devices.filter((d) => d.environmentId !== peer) };
    expect(syncBlocker(pair)).toEqual(issue);
  });
});

it("a problem of this computer's own connection keeps sync from starting", () => {
  const issue: SyncIssue = { reason: "login_required", environmentId: here };
  const state = group({ issues: [issue] });
  const devices = state.devices.map((d) =>
    d.environmentId === here ? { ...d, issues: [issue] } : d,
  );
  expect(syncBlocker({ ...state, devices })).toEqual(issue);
});
