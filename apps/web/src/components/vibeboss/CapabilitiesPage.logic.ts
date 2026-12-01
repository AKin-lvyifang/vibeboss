import {
  estimateTextTokens,
  type ServerProvider,
  type VibeBossAgentKind,
  type VibeBossCapabilities,
  type VibeBossCapabilitySection,
} from "@t3tools/contracts";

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
  /** The native agent kind, or the provider instance id for agents VibeBoss only reads. */
  readonly key: string;
  readonly kind: VibeBossAgentKind | null;
  readonly provider: ServerProvider;
  /** Every enabled provider sharing this config, so team roles on a second account still map here. */
  readonly instanceIds: ReadonlyArray<string>;
  readonly window: number;
}

export interface PageInstall {
  readonly agent: string;
  readonly enabled: boolean;
  readonly tokens: number | null;
  readonly editable: boolean;
}

export interface PageItem {
  readonly name: string;
  readonly differs: boolean;
  readonly installs: ReadonlyArray<PageInstall>;
}

export type PageItems = Record<VibeBossCapabilitySection, ReadonlyArray<PageItem>>;

/** One entry per agent config: two accounts of one CLI share its skills and MCP servers. */
export function pageAgents(providers: ReadonlyArray<ServerProvider>): Array<PageAgent> {
  const agents: Array<PageAgent> = [];
  for (const provider of providers) {
    const kind = NATIVE_KIND[provider.driver] ?? null;
    const key = kind ?? provider.instanceId;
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

/** Native configs from the server, plus the skills other agents report about themselves (read-only). */
export function pageItems(
  data: VibeBossCapabilities | null,
  agents: ReadonlyArray<PageAgent>,
): PageItems {
  const present = new Set(agents.map((agent) => agent.key));
  const build = (section: VibeBossCapabilitySection): Array<PageItem> => {
    const items = new Map<string, { differs: boolean; installs: Array<PageInstall> }>();
    for (const item of data?.[section] ?? []) {
      const installs = item.installs
        .filter((install) => present.has(install.kind))
        .map((install) => ({ ...install, agent: install.kind }));
      if (installs.length > 0) items.set(item.name, { differs: item.differs, installs });
    }
    if (section === "skills") {
      for (const agent of agents) {
        if (agent.kind !== null) continue;
        for (const skill of agent.provider.skills) {
          if (!skill.enabled) continue;
          const tokens = estimateTextTokens(`${skill.name}\n${skill.description ?? ""}`);
          const entry = items.get(skill.name) ?? { differs: false, installs: [] };
          entry.installs.push({ agent: agent.key, enabled: true, tokens, editable: false });
          items.set(skill.name, entry);
        }
      }
    }
    return [...items.entries()]
      .map(([name, entry]) => ({ name, ...entry }))
      .toSorted((left, right) => left.name.localeCompare(right.name));
  };
  return { skills: build("skills"), mcpServers: build("mcpServers"), plugins: build("plugins") };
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

/** What the agent's enabled items keep in context; items without an estimate are counted apart. */
export function agentUsage(items: PageItems, agent: string): AgentUsage {
  const bySection = { skills: 0, mcpServers: 0, plugins: 0 };
  let unknown = 0;
  const top: Array<AgentUsage["top"][number]> = [];
  for (const section of SECTIONS) {
    for (const item of items[section]) {
      const install = installOf(item, agent);
      if (!install?.enabled) continue;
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
