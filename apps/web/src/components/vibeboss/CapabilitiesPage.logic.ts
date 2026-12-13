import {
  suggestMcpServerName,
  type AgentMcpServer,
  type McpServerConfig,
  type McpServerTransport,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
  type VibeBossAgentKind,
  type VibeBossBuiltin,
  type VibeBossBuiltins,
  type VibeBossCapabilities,
  type VibeBossCapabilityInstall,
  type VibeBossCapabilitySection,
  type VibeBossSetCapabilityInput,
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
  /** The part of `bySection.mcpServers` the unified servers bring. */
  readonly unified: number;
  readonly total: number;
  readonly unknown: number;
  readonly top: ReadonlyArray<{
    section: VibeBossCapabilitySection;
    item: PageItem;
    tokens: number;
    /** A unified server; `item` then only carries its name. */
    unified: boolean;
  }>;
}

/** A unified server the agent receives, with its borrowed estimate. */
export interface UnifiedUsage {
  readonly name: string;
  readonly tokens: number | null;
}

/**
 * What the agent's items in effect keep in context, its unified servers included; items without
 * an estimate are counted apart.
 */
export function agentUsage(
  items: PageItems,
  agent: string,
  unifiedServers: ReadonlyArray<UnifiedUsage> = [],
): AgentUsage {
  const bySection = { skills: 0, mcpServers: 0, plugins: 0 };
  let unknown = 0;
  let unified = 0;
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
      top.push({ section, item, tokens: install.tokens, unified: false });
    }
  }
  for (const server of unifiedServers) {
    if (server.tokens === null) {
      unknown += 1;
      continue;
    }
    bySection.mcpServers += server.tokens;
    unified += server.tokens;
    const item = { key: `unified:${server.name}`, name: server.name, differs: false, installs: [] };
    top.push({ section: "mcpServers", item, tokens: server.tokens, unified: true });
  }
  return {
    bySection,
    unified,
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

// ── Unified MCP servers ─────────────────────────────────────────────
// The environment's own `mcpServers`, which VibeBoss hands every agent's sessions. The page shows
// them above the servers each agent configures itself.

export type UnifiedServers = Readonly<Record<string, McpServerConfig>>;

/** The unified name an agent's own server goes by once promoted. */
export const unifiedNameOf = (name: string) => suggestMcpServerName(name, new Set());

function unifiedFor(unified: UnifiedServers, itemName: string) {
  const name = unifiedNameOf(itemName);
  return Object.hasOwn(unified, name) ? unified[name] : undefined;
}

/** Agents VibeBoss starts over ACP only take servers it can start by command. */
export const receivesUnified = (agent: PageAgent, transport: McpServerTransport) =>
  agent.kind !== null || transport.type === "stdio";

/**
 * How an agent's own copy relates to the unified one: kept off since the agent gets the unified
 * one, or still on beside it. Agents that can't receive the unified one keep theirs unmarked.
 */
export function unifiedMark(
  item: PageItem,
  agent: PageAgent | undefined,
  unified: UnifiedServers,
): "unified" | "duplicate" | null {
  if (!agent) return null;
  const install = installOf(item, agent.key);
  const config = unifiedFor(unified, item.name);
  if (!install || !config?.enabled || !receivesUnified(agent, config.transport)) return null;
  return install.enabled ? "duplicate" : "unified";
}

/** Promoting a server: the own copies it can switch off, and the agents that keep theirs. */
export function promotionSplit(
  item: PageItem,
  agents: ReadonlyArray<PageAgent>,
  transport: McpServerTransport,
): { close: Array<PageInstall>; keep: Array<PageAgent> } {
  const close: Array<PageInstall> = [];
  const keep: Array<PageAgent> = [];
  for (const install of item.installs) {
    const agent = agents.find((candidate) => candidate.key === install.agent);
    if (!agent || !install.enabled) continue;
    if (!receivesUnified(agent, transport)) keep.push(agent);
    else if (install.editable) close.push(install);
  }
  return { close, keep };
}

/** Own copies left off that would lose the server once the unified one goes away. */
export function copiesToRestore(
  item: PageItem | undefined,
  agents: ReadonlyArray<PageAgent>,
  transport: McpServerTransport,
): Array<PageInstall> {
  return (item?.installs ?? []).filter((install) => {
    const agent = agents.find((candidate) => candidate.key === install.agent);
    return (
      agent !== undefined &&
      !install.enabled &&
      install.editable &&
      receivesUnified(agent, transport)
    );
  });
}

/** The agent's own row a unified server stands for, if any. */
export const ownItemFor = (items: ReadonlyArray<PageItem>, unifiedName: string) =>
  items.find((item) => unifiedNameOf(item.name) === unifiedName);

/**
 * A unified server's context cost, borrowed from an agent that loads the same server itself:
 * VibeBoss measures servers only in the agents' own configs.
 */
export function unifiedTokens(items: ReadonlyArray<PageItem>, unifiedName: string) {
  const tokens = items
    .filter((item) => unifiedNameOf(item.name) === unifiedName)
    .flatMap((item) => item.installs.flatMap((install) => install.tokens ?? []));
  return tokens.length === 0 ? null : Math.max(...tokens);
}

/** Where a server can be promoted from: each agent whose own config VibeBoss can read for it. */
export interface PromoteSource {
  /** Unique among one server's sources: the agent, plus which of its files when it has two. */
  readonly key: string;
  readonly agent: PageAgent;
  readonly server: AgentMcpServer;
  /** Which of the agent's own files, when two of them write the server differently. */
  readonly variant: "cli" | "app" | null;
}

// Antigravity keeps one file for its CLI and one for its app; VibeBoss reads both.
const AGY_APP_FILE = "/.gemini/antigravity/";

export function promoteSources(
  item: PageItem,
  agents: ReadonlyArray<PageAgent>,
  found: ReadonlyArray<AgentMcpServer>,
): Array<PromoteSource> {
  return item.installs.flatMap((install) => {
    const agent = agents.find((candidate) => candidate.key === install.agent);
    if (!agent) return [];
    const ofAgent = (server: AgentMcpServer) =>
      server.sources.filter((source) => source.driver === agent.provider.driver);
    const matching = found.filter(
      (server) => server.name === item.name && ofAgent(server).length > 0,
    );
    // User-wide entries before a single project's; the CLI's file comes first.
    const userWide = matching.filter((server) => ofAgent(server).some((source) => !source.project));
    const servers = userWide.length > 0 ? userWide : matching.slice(0, 1);
    return servers.map((server, index) => {
      const variant =
        servers.length < 2
          ? null
          : ofAgent(server).every((source) => source.file.includes(AGY_APP_FILE))
            ? ("app" as const)
            : ("cli" as const);
      return { key: index === 0 ? agent.key : `${agent.key}#${index}`, agent, server, variant };
    });
  });
}

const variablesOf = (config: McpServerConfig) =>
  config.transport.type === "stdio" ? config.transport.env : config.transport.headers;

/**
 * Values it can't start without: empty, and not kept in the secret store. Only `current`, the server
 * as saved now, proves a value is stored: a stale copy (an old undo, a removed server brought back)
 * may claim one the store no longer holds. The "sensitive" flag plays no part; a user can untick it.
 */
export function missingValues(
  config: McpServerConfig,
  current: McpServerConfig | undefined,
): Array<string> {
  // Environment variables and headers keep their secrets apart: none carries over a switch.
  const sameKind = current?.transport.type === config.transport.type;
  const stored = new Set(
    (current === undefined || !sameKind ? [] : variablesOf(current))
      .filter((variable) => variable.valueRedacted === true)
      .map((variable) => variable.name),
  );
  return variablesOf(config)
    .filter(
      (variable) =>
        variable.value.length === 0 &&
        !(
          variable.valueRedacted === true &&
          stored.has(variable.storedAs?.variable ?? variable.name)
        ),
    )
    .map((variable) => variable.name);
}

/** What's saved instead of an enable that lacks values: switched off, stale stored claims dropped. */
export function heldOff(
  config: McpServerConfig,
  current: McpServerConfig | undefined,
): McpServerConfig {
  const missing = new Set(missingValues(config, current));
  const clear = (variables: ReturnType<typeof variablesOf>) =>
    variables.map((variable) =>
      missing.has(variable.name)
        ? { name: variable.name, value: "", sensitive: variable.sensitive }
        : variable,
    );
  const transport =
    config.transport.type === "stdio"
      ? { ...config.transport, env: clear(config.transport.env) }
      : { ...config.transport, headers: clear(config.transport.headers) };
  return { enabled: false, transport };
}

/** Whether a save typed, renamed or dropped a secret, which an undo can't take back. */
export function secretsChanged(previous: McpServerConfig, next: McpServerConfig) {
  const kept = variablesOf(next).filter((variable) => variable.valueRedacted === true);
  const saved = variablesOf(previous).filter((variable) => variable.valueRedacted === true);
  return (
    variablesOf(next).some((variable) => variable.sensitive && variable.value.length > 0) ||
    saved.some(
      (variable) =>
        !kept.some((other) => other.name === variable.name && other.storedAs === undefined),
    )
  );
}

/** An MCP server an agent failed to start, as `mcpFailuresByEnvironmentAtom` lists them. */
export interface PageMcpFailure {
  readonly name: string;
  readonly instanceId: string;
}

/**
 * Places start failures on the MCP tab: unified rows take every agent's failure of their name,
 * agent rows only the selected agent's, and names with no row at all go to the notice on top.
 */
export function mcpFailurePlacement<F extends PageMcpFailure>(
  failures: ReadonlyArray<F>,
  unifiedNames: ReadonlyArray<string>,
  agentItemNames: ReadonlyArray<string>,
  selected: Pick<PageAgent, "instanceIds"> | undefined,
) {
  const unified = new Map<string, Array<F>>();
  const agent = new Map<string, Array<F>>();
  const unmatched: Array<F> = [];
  const add = (map: Map<string, Array<F>>, failure: F) =>
    map.set(failure.name, [...(map.get(failure.name) ?? []), failure]);
  for (const failure of failures) {
    const onUnified = unifiedNames.includes(failure.name);
    const onAgent = agentItemNames.includes(failure.name);
    if (onUnified) add(unified, failure);
    if (onAgent && selected?.instanceIds.includes(failure.instanceId)) add(agent, failure);
    if (!onUnified && !onAgent) unmatched.push(failure);
  }
  return { unified, agent, unmatched };
}
