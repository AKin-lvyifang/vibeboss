import type {
  ProviderInstanceId,
  ServerProvider,
  ServerSettings,
  VibeBossAgentKind,
  VibeBossBuiltin,
  VibeBossBuiltins,
  VibeBossCapabilities,
  VibeBossCapabilityInstall,
  VibeBossCapabilitySection,
  VibeBossSetCapabilityInput,
} from "@t3tools/contracts";
import { acpLocalPresetForInstance } from "../settings/acpLocalPresets";

export const SECTIONS: ReadonlyArray<VibeBossCapabilitySection> = [
  "skills",
  "mcpServers",
  "plugins",
];

const NATIVE_KIND: Partial<Record<string, VibeBossAgentKind>> = {
  claudeAgent: "claude",
  codex: "codex",
  antigravity: "agy",
};

// Rough defaults; the page only needs the order of magnitude to flag heavy setups.
const CONTEXT_WINDOW: Partial<Record<string, number>> = {
  claudeAgent: 200_000,
  codex: 272_000,
  antigravity: 1_000_000,
};
const DEFAULT_CONTEXT_WINDOW = 128_000;

/** Above this share of the window the total turns into a warning. */
export const HIGH_USAGE_SHARE = 0.1;

export interface PageAgent {
  /** `native:<kind>` for agents whose config VibeBoss reads itself, `instance:<id>` for the rest. */
  readonly key: string;
  readonly kind: VibeBossAgentKind | null;
  readonly provider: ServerProvider;
  /** Every enabled provider sharing this config, so team roles on a second account still map here. */
  readonly instanceIds: ReadonlyArray<string>;
  readonly window: number;
}

/** What a switch writes to: a native agent's item by name, or an instance's item by its id. */
export type CapabilityTarget =
  | { readonly kind: VibeBossAgentKind; readonly name: string }
  | { readonly instanceId: ProviderInstanceId; readonly id: string };

export interface PageInstall {
  readonly agent: string;
  /** The item's own switch. */
  readonly enabled: boolean;
  /** In effect: on, and not held off by a parent such as its plugin. */
  readonly active: boolean;
  readonly tokens: number | null;
  readonly editable: boolean;
  readonly target: CapabilityTarget;
}

export interface PageItem {
  readonly key: string;
  readonly name: string;
  readonly differs: boolean;
  readonly installs: ReadonlyArray<PageInstall>;
}

export type PageItems = Record<VibeBossCapabilitySection, ReadonlyArray<PageItem>>;

const nativeKey = (kind: VibeBossAgentKind) => `native:${kind}`;
const instanceKey = (instanceId: string) => `instance:${instanceId}`;

/** One entry per agent config: two accounts of one CLI share its skills and MCP servers. */
export function pageAgents(
  providers: ReadonlyArray<ServerProvider>,
  providerInstances: ServerSettings["providerInstances"],
): Array<PageAgent> {
  const agents: Array<PageAgent> = [];
  for (const provider of providers) {
    if (!provider.enabled) continue;
    if (acpLocalPresetForInstance(providerInstances[provider.instanceId])?.id === "doubao")
      continue;
    const kind = NATIVE_KIND[provider.driver] ?? null;
    const key = kind ? nativeKey(kind) : instanceKey(provider.instanceId);
    const index = agents.findIndex((agent) => agent.key === key);
    if (index >= 0) {
      const agent = agents[index]!;
      agents[index] = { ...agent, instanceIds: [...agent.instanceIds, provider.instanceId] };
      continue;
    }
    const window = CONTEXT_WINDOW[provider.driver] ?? DEFAULT_CONTEXT_WINDOW;
    agents.push({ key, kind, provider, instanceIds: [provider.instanceId], window });
  }
  return agents;
}

export const agentForInstance = (agents: ReadonlyArray<PageAgent>, instanceId: string) =>
  agents.find((agent) => agent.instanceIds.includes(instanceId));

function pageInstall(install: VibeBossCapabilityInstall, name: string): PageInstall {
  const shared = { enabled: install.enabled, tokens: install.tokens, editable: install.editable };
  return install.kind !== undefined
    ? {
        ...shared,
        agent: nativeKey(install.kind),
        active: install.enabled,
        target: { kind: install.kind, name },
      }
    : {
        ...shared,
        agent: instanceKey(install.instanceId),
        active: install.effectiveEnabled,
        target: { instanceId: install.instanceId, id: install.id },
      };
}

/**
 * Merges the native configs and each instance's own report into rows by name. An agent with two
 * items of one name (MCP servers of different plugins) gets a second row.
 */
export function pageItems(
  sources: ReadonlyArray<VibeBossCapabilities | null>,
  agents: ReadonlyArray<PageAgent>,
): PageItems {
  const present = new Set(agents.map((agent) => agent.key));
  const build = (section: VibeBossCapabilitySection): Array<PageItem> => {
    const rows = new Map<string, Array<{ differs: boolean; installs: Array<PageInstall> }>>();
    for (const source of sources) {
      for (const item of source?.[section] ?? []) {
        for (const install of item.installs) {
          const entry = pageInstall(install, item.name);
          if (!present.has(entry.agent)) continue;
          const named = rows.get(item.name) ?? [];
          rows.set(item.name, named);
          let row = named.find((candidate) =>
            candidate.installs.every((other) => other.agent !== entry.agent),
          );
          if (!row) {
            row = { differs: false, installs: [] };
            named.push(row);
          }
          row.differs ||= item.differs;
          row.installs.push(entry);
        }
      }
    }
    return [...rows.entries()]
      .flatMap(([name, named]) =>
        named.map((row, index) => ({ key: index === 0 ? name : `${name}#${index}`, name, ...row })),
      )
      .toSorted((left, right) => left.name.localeCompare(right.name));
  };
  return { skills: build("skills"), mcpServers: build("mcpServers"), plugins: build("plugins") };
}

/** The write for one install's switch. */
export function setCapabilityInput(
  section: VibeBossCapabilitySection,
  target: CapabilityTarget,
  enabled: boolean,
): VibeBossSetCapabilityInput {
  return "kind" in target
    ? { section, kind: target.kind, name: target.name, enabled }
    : { section, instanceId: target.instanceId, id: target.id, enabled };
}

export const installOf = (item: PageItem, agent: string) =>
  item.installs.find((install) => install.agent === agent);

export interface AgentUsage {
  readonly bySection: Record<VibeBossCapabilitySection, number>;
  readonly total: number;
  readonly unknown: number;
  readonly top: ReadonlyArray<{
    section: VibeBossCapabilitySection;
    item: PageItem;
    tokens: number;
  }>;
}

/** What the agent's items in effect keep in context; items without an estimate are counted apart. */
export function agentUsage(items: PageItems, agent: string): AgentUsage {
  const bySection = { skills: 0, mcpServers: 0, plugins: 0 };
  let unknown = 0;
  const top: Array<AgentUsage["top"][number]> = [];
  for (const section of SECTIONS) {
    for (const item of items[section]) {
      const install = installOf(item, agent);
      if (!install?.active) continue;
      if (install.tokens === null) {
        unknown += 1;
        continue;
      }
      bySection[section] += install.tokens;
      top.push({ section, item, tokens: install.tokens });
    }
  }
  return {
    bySection,
    total: bySection.skills + bySection.mcpServers + bySection.plugins,
    unknown,
    top: top.toSorted((left, right) => right.tokens - left.tokens).slice(0, 6),
  };
}

export const builtinState = (
  builtin: VibeBossBuiltin | undefined,
  kind: VibeBossAgentKind | null,
) =>
  kind === null ? undefined : builtin?.installs.find((install) => install.kind === kind)?.state;

/** Built-ins the agent lacks that no listed row stands for yet. */
export function missingBuiltins(
  builtins: VibeBossBuiltins | null,
  items: ReadonlyArray<PageItem>,
  section: VibeBossCapabilitySection,
  kind: VibeBossAgentKind | null,
): Array<VibeBossBuiltin> {
  const listed = new Set(items.map((item) => item.name));
  return (builtins?.items ?? []).filter(
    (builtin) =>
      builtin.section === section &&
      !listed.has(builtin.id) &&
      builtinState(builtin, kind) === "missing",
  );
}

/** One click installs these: recommended, missing, and installable without asking anything. */
export function recommendedMissing(
  builtins: VibeBossBuiltins | null,
  kind: VibeBossAgentKind | null,
): Array<string> {
  return (builtins?.items ?? [])
    .filter(
      (builtin) =>
        builtin.recommended &&
        builtinState(builtin, kind) === "missing" &&
        (builtin.needs === "none" || (builtin.needs === "lark-cli" && builtins?.larkCli === true)),
    )
    .map((builtin) => builtin.id);
}
