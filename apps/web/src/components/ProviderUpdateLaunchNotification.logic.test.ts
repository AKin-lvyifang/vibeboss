import { canUpdateProvider } from "@t3tools/client-runtime/provider-update";
import {
  canOneClickUpdateProviderCandidate,
  isProviderUpdateCandidate,
  type ProviderUpdateCandidate,
} from "@t3tools/client-runtime/provider-update-all";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { describe, expect, it } from "vite-plus/test";
import {
  countUpdatedProviders,
  getProviderUpdateRunOutcome,
  getProviderUpdateRunToastView,
  getProviderUpdateSidebarPillView,
  reuseProviderUpdateCandidates,
} from "./ProviderUpdateLaunchNotification.logic";

const checkedAt = "2026-04-23T10:00:00.000Z";
const sessionStartedAt = "2026-04-23T09:59:00.000Z";
const laterCheckedAt = "2026-04-23T10:01:00.000Z";

const driver = (value: string) => ProviderDriverKind.make(value);
const instanceId = (value: string) => ProviderInstanceId.make(value);

function provider(input: {
  readonly driver: ReturnType<typeof ProviderDriverKind.make>;
  readonly instanceId?: ReturnType<typeof ProviderInstanceId.make>;
  readonly displayName?: string;
  readonly installationId?: string;
  readonly enabled?: boolean;
  readonly version?: string | null;
  readonly latestVersion?: string | null;
  readonly canUpdate?: boolean;
  readonly updateCommand?: string | null;
  readonly updateState?: ServerProvider["updateState"];
  readonly advisoryStatus?: NonNullable<ServerProvider["versionAdvisory"]>["status"];
}): ServerProvider {
  const result: ServerProvider = {
    instanceId: input.instanceId ?? instanceId(String(input.driver)),
    driver: input.driver,
    ...(input.displayName ? { displayName: input.displayName } : {}),
    enabled: input.enabled ?? true,
    installed: true,
    version: input.version ?? "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    versionAdvisory: {
      ...(input.installationId ? { installationId: input.installationId } : {}),
      status: input.advisoryStatus ?? "behind_latest",
      currentVersion: input.version ?? "1.0.0",
      latestVersion: "latestVersion" in input ? input.latestVersion : "1.1.0",
      updateCommand: "updateCommand" in input ? input.updateCommand : "npm install -g provider",
      canUpdate: input.canUpdate ?? true,
      checkedAt,
      message: "Update available.",
    },
  };

  if (input.updateState) {
    return { ...result, updateState: input.updateState };
  }

  return result;
}

function updateCandidate(input: Parameters<typeof provider>[0]): ProviderUpdateCandidate {
  return provider(input) as ProviderUpdateCandidate;
}

describe("provider update launch notification logic", () => {
  it("keeps update targets across check-time refreshes until the chosen instance changes", () => {
    const a = provider({ driver: driver("codex"), instanceId: instanceId("codex-a") });
    const b = provider({ driver: driver("codex"), instanceId: instanceId("codex-b") });
    const at = (id: string, time: string): ServerProvider => ({
      ...(id === "codex-a" ? a : b),
      checkedAt: time,
    });
    const first = reuseProviderUpdateCandidates(null, [
      at("codex-a", laterCheckedAt),
      at("codex-b", checkedAt),
    ]);
    expect(first.map((candidate) => candidate.instanceId)).toEqual(["codex-a"]);

    const refreshedA = reuseProviderUpdateCandidates(first, [
      at("codex-a", "2026-04-23T10:01:30.000Z"),
      at("codex-b", checkedAt),
    ]);
    expect(refreshedA).toBe(first);

    const refreshedB = reuseProviderUpdateCandidates(refreshedA, [
      at("codex-a", "2026-04-23T10:01:30.000Z"),
      at("codex-b", "2026-04-23T10:02:00.000Z"),
    ]);
    expect(refreshedB.map((candidate) => candidate.instanceId)).toEqual(["codex-b"]);
  });

  it("offers one-click updates for a managed runtime that has no update command", () => {
    const candidate = updateCandidate({
      driver: driver("antigravity"),
      latestVersion: "1.5.18",
      updateCommand: null,
    });
    const manual = updateCandidate({
      driver: driver("antigravity"),
      latestVersion: "1.5.18",
      canUpdate: false,
      updateCommand: null,
    });

    expect(canOneClickUpdateProviderCandidate(candidate, [candidate])).toBe(true);
    expect(canOneClickUpdateProviderCandidate(manual, [manual])).toBe(false);
    expect(canUpdateProvider(candidate)).toBe(true);
    expect(canUpdateProvider(manual)).toBe(false);
  });

  it("updates each external agent installation once and reports it by its own name", () => {
    const agent = (
      name: string,
      installationId: string,
      extra: Partial<Parameters<typeof provider>[0]> = {},
    ) =>
      provider({
        driver: driver("acpRegistry"),
        instanceId: instanceId(name.replaceAll(" ", "-")),
        displayName: name,
        installationId,
        updateCommand: null,
        ...extra,
      });
    const names = (providers: ReadonlyArray<ServerProvider>) =>
      reuseProviderUpdateCandidates(null, providers).map((candidate) => candidate.displayName);
    const state = (
      status: NonNullable<ServerProvider["updateState"]>["status"],
      message: string,
    ): NonNullable<ServerProvider["updateState"]> => ({
      status,
      startedAt: checkedAt,
      finishedAt: status === "running" ? null : laterCheckedAt,
      message,
      output: null,
    });

    const one = agent("Agent One", "a");
    const two = agent("Agent Two", "b");
    expect(names([one, two])).toEqual(["Agent One", "Agent Two"]);
    expect(names([one, agent("Agent One Work", "a"), two])).toEqual(["Agent One", "Agent Two"]);
    expect(names([agent("Manual", "m", { canUpdate: false }), one, two])).toEqual([
      "Agent One",
      "Agent Two",
    ]);
    expect(
      names([
        one,
        agent("Agent One Work", "a", { updateState: state("running", "Installing") }),
        two,
      ]),
    ).toEqual(["Agent Two"]);

    const runs = [
      agent("Agent One", "a", { updateState: state("succeeded", "Provider updated.") }),
      agent("Agent Two", "b", { updateState: state("succeeded", "Provider updated.") }),
    ].map((updated) => ({
      environmentId: EnvironmentId.make("local"),
      machineLabel: "Mac",
      provider: updated,
      result: AsyncResult.success({ providers: [updated] }),
    }));
    expect(countUpdatedProviders(runs.map((run) => getProviderUpdateRunOutcome(run)))).toBe(2);
    expect(getProviderUpdateRunToastView(runs)?.title).toBe("2 providers updated");

    const failed = [
      agent("Agent One", "a", { updateState: state("failed", "offline") }),
      agent("Agent One Work", "a", { updateState: state("failed", "offline") }),
      agent("Agent Two", "b", { updateState: state("failed", "offline") }),
    ];
    const both = getProviderUpdateSidebarPillView(failed, { visibleAfterIso: sessionStartedAt });
    expect(both).toMatchObject({
      title: "2 provider updates failed",
      description: "Agent One and Agent Two failed to update. Check provider settings for details.",
    });
    expect(
      getProviderUpdateSidebarPillView(failed, {
        visibleAfterIso: sessionStartedAt,
        dismissedKeys: new Set(both?.dismissKeys?.slice(0, 1)),
      }),
    ).toMatchObject({ title: "Agent Two v1.1.0 update failed", description: "offline" });
  });

  it("shows a newer success before falling back to an older failure", () => {
    const providers = [
      provider({
        driver: driver("claudeAgent"),
        updateState: {
          status: "failed",
          startedAt: checkedAt,
          finishedAt: checkedAt,
          message: "Update command exited with code 1.",
          output: null,
        },
      }),
      provider({
        driver: driver("codex"),
        version: "1.2.0",
        latestVersion: "1.2.0",
        advisoryStatus: "current",
        updateState: {
          status: "succeeded",
          startedAt: laterCheckedAt,
          finishedAt: laterCheckedAt,
          message: "Provider updated.",
          output: null,
        },
      }),
    ] satisfies ReadonlyArray<ServerProvider>;

    const successView = getProviderUpdateSidebarPillView(providers, {
      visibleAfterIso: sessionStartedAt,
    });
    expect(successView).toMatchObject({
      key: "succeeded:codex:2026-04-23T10:01:00.000Z:Provider updated.",
      tone: "success",
      title: "Codex updated: v1.2.0",
    });

    const failureView = getProviderUpdateSidebarPillView(providers, {
      visibleAfterIso: sessionStartedAt,
      dismissedKeys: new Set(["succeeded:codex:2026-04-23T10:01:00.000Z:Provider updated."]),
    });
    expect(failureView).toMatchObject({
      key: "failed:claudeAgent:2026-04-23T10:00:00.000Z:Update command exited with code 1.",
      tone: "error",
      title: "Claude v1.1.0 update failed",
    });
  });
});

it("does not offer incompatible latest versions and restores suggestions after policy relaxation", () => {
  const installed = provider({ driver: driver("codex") });
  for (const latestVersionStatus of ["broken", "unsupported", "supported", "unknown"] as const) {
    const snapshot: ServerProvider = {
      ...installed,
      compatibilityAdvisory: {
        status: "supported",
        latestVersionStatus,
        message: null,
        recommendedRange: null,
        recommendedVersion: null,
      },
    };
    const expected = latestVersionStatus === "supported" || latestVersionStatus === "unknown";
    expect(isProviderUpdateCandidate(snapshot)).toBe(expected);
    expect(canUpdateProvider(snapshot)).toBe(expected);
  }
});
