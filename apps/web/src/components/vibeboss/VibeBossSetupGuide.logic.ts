import type { ProviderInstanceConfig, ServerProvider } from "@t3tools/contracts";

import { groupWelcomeAgents, welcomeAgentState } from "../../onboarding/welcomePage.logic";
import { acpInstanceIconSource } from "../../providerInstances";
import { acpLocalPresetForInstance } from "../settings/acpLocalPresets";

type GroupInput = Parameters<typeof groupWelcomeAgents>;
export type SetupGuideState = ReturnType<typeof welcomeAgentState>;

/** One row of the setup guide: an agent the server reports, or a built-in preset not yet added. */
export type SetupGuideEntry =
  | {
      readonly kind: "instance";
      readonly key: string;
      readonly provider: ServerProvider;
      readonly state: SetupGuideState;
      readonly presetId: string | undefined;
      readonly icon: ReturnType<typeof acpInstanceIconSource> | null;
    }
  | {
      readonly kind: "preset";
      readonly key: string;
      readonly presetId: string;
      readonly name: string;
      /** "add": the computer has the CLI but VibeBoss has no instance for it yet. */
      readonly state: "install" | "add";
    };

export const presetGuideKey = (presetId: string) => `preset:${presetId}`;

const INSTALLED_ORDER: Record<string, number> = {
  ready: 0,
  signIn: 1,
  add: 2,
  attention: 3,
  disabled: 4,
};

/**
 * The guide's two groups. It reuses the Welcome page's grouping, so turned-off, broken and
 * project-only agents count the same way. Agents the server lists but nobody has installed stay
 * out unless they are first-class (Claude Code, Codex, Antigravity) or a VibeBoss preset, so the
 * list stays the short one users recognize. The dev-only replay agent never shows.
 */
export function buildSetupGuide(input: {
  readonly providers: GroupInput[0];
  readonly settings: GroupInput[1];
  readonly nameOf: GroupInput[2];
  readonly isAllowed: GroupInput[3];
  readonly presets: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  /** Whether the computer has a preset's CLI, for presets without an instance; unknown when absent. */
  readonly presetInstalled?: (presetId: string) => boolean | undefined;
}) {
  const grouped = groupWelcomeAgents(
    input.providers,
    input.settings,
    input.nameOf,
    input.isAllowed,
  );
  const instances = input.settings?.providerInstances ?? {};
  const instanceOf = (provider: ServerProvider) =>
    (instances as Readonly<Record<string, ProviderInstanceConfig>>)[provider.instanceId];
  const presetOf = (provider: ServerProvider) =>
    acpLocalPresetForInstance(instanceOf(provider))?.id;
  const installed: SetupGuideEntry[] = [];
  const notInstalled: SetupGuideEntry[] = [];
  const seenPresets = new Set<string>();
  const firstClassIds = new Set(grouped.firstClass.map((provider) => provider.instanceId));
  for (const provider of [...grouped.firstClass, ...grouped.found, ...grouped.available]) {
    if (provider.instanceId === "devReplay") continue;
    const presetId = presetOf(provider);
    if (presetId) seenPresets.add(presetId);
    const listed =
      firstClassIds.has(provider.instanceId) ||
      presetId !== undefined ||
      grouped.found.includes(provider);
    if (!listed) continue;
    const state = welcomeAgentState(provider, input.settings);
    const entry: SetupGuideEntry = {
      kind: "instance",
      key: provider.instanceId,
      provider,
      state,
      presetId,
      icon:
        provider.driver === "acpRegistry"
          ? acpInstanceIconSource(instanceOf(provider)?.config)
          : null,
    };
    if (state === "install" || state === "checking" || !provider.installed) {
      notInstalled.push(entry);
    } else {
      installed.push(entry);
    }
  }
  for (const preset of input.presets) {
    if (seenPresets.has(preset.id)) continue;
    const found = input.presetInstalled?.(preset.id) === true;
    (found ? installed : notInstalled).push({
      kind: "preset",
      key: presetGuideKey(preset.id),
      presetId: preset.id,
      name: preset.name,
      state: found ? "add" : "install",
    });
  }
  installed.sort((a, b) => (INSTALLED_ORDER[a.state] ?? 9) - (INSTALLED_ORDER[b.state] ?? 9));
  return {
    checking: grouped.checking,
    readyCount: grouped.readyCount,
    installed,
    notInstalled,
  };
}

/**
 * An ACP agent the server could start but whose sign-in it cannot see: its probe reports auth
 * "unknown" for good, so the guide says "available" rather than "ready". Chat stays offered.
 */
export function isAvailableUnconfirmed(entry: SetupGuideEntry): boolean {
  return (
    entry.kind === "instance" &&
    entry.state === "ready" &&
    entry.provider.driver === "acpRegistry" &&
    entry.provider.auth.status === "unknown"
  );
}

/** Finds the guide's focused agent again after Settings; a preset added there becomes its instance. */
export function findSetupGuideEntry(
  entries: ReadonlyArray<SetupGuideEntry>,
  key: string,
): SetupGuideEntry | undefined {
  const exact = entries.find((entry) => entry.key === key);
  if (exact) return exact;
  if (!key.startsWith("preset:")) return undefined;
  const presetId = key.slice("preset:".length);
  return entries.find((entry) => entry.kind === "instance" && entry.presetId === presetId);
}

/** 0 install, 1 sign in, 2 chat: the three steps the focused view shows. */
export function setupGuideStep(state: SetupGuideEntry["state"]): 0 | 1 | 2 {
  if (state === "ready") return 2;
  if (state === "install" || state === "checking") return 0;
  return 1;
}
