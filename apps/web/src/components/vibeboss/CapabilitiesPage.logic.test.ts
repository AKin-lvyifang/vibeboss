import type {
  AgentMcpServer,
  McpServerConfig,
  ProviderDriverKind,
  ProviderInstanceId,
  ServerProvider,
  VibeBossBuiltins,
  VibeBossCapabilities,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import {
  agentForInstance,
  agentUsage,
  copiesToRestore,
  heldOff,
  mcpFailurePlacement,
  missingValues,
  secretsChanged,
  missingBuiltins,
  promoteSources,
  promotionSplit,
  unifiedMark,
  unifiedTokens,
  pageAgents,
  pageItems,
  recommendedMissing,
  setCapabilityInput,
} from "./CapabilitiesPage.logic";

const provider = (instanceId: string, driver: string) =>
  ({ instanceId, driver, enabled: true, skills: [] }) as unknown as ServerProvider;

const helper = "helper" as ProviderInstanceId;
const providers = [
  provider("claudeAgent", "claudeAgent"),
  provider("codex", "codex"),
  provider("codex-work", "codex"),
  provider(helper, "acpRegistry"),
];

const data: VibeBossCapabilities = {
  skills: [
    {
      name: "pdf",
      kinds: ["claude", "codex"],
      differs: false,
      installs: [
        { kind: "claude", enabled: true, tokens: 30, editable: true },
        { kind: "codex", enabled: false, tokens: 30, editable: true },
      ],
    },
    {
      name: "gemini-only",
      kinds: ["agy"],
      differs: false,
      installs: [{ kind: "agy", enabled: true, tokens: 5, editable: false }],
    },
  ],
  mcpServers: [
    {
      name: "figma",
      kinds: ["claude"],
      differs: false,
      installs: [{ kind: "claude", enabled: true, tokens: null, editable: true }],
    },
  ],
  plugins: [],
};

const instanceItem = (
  name: string,
  id: string,
  enabled: boolean,
  effectiveEnabled: boolean,
  tokens: number | null,
) => ({
  name,
  kinds: [],
  differs: false,
  installs: [{ instanceId: helper, id, enabled, effectiveEnabled, tokens, editable: true }],
});

const helperData: VibeBossCapabilities = {
  skills: [
    instanceItem("pdf", "pdf", true, true, 6),
    instanceItem("notes", "notes", false, false, 4),
  ],
  mcpServers: [
    instanceItem("figma", "design/figma", true, true, 400),
    instanceItem("figma", "files/figma", true, false, 200),
  ],
  plugins: [],
};

it("lists one agent per config and maps a second account to it", () => {
  const agents = pageAgents(providers, {});
  expect(agents.map((agent) => agent.key)).toEqual([
    "native:claude",
    "native:codex",
    "instance:helper",
  ]);
  expect(agentForInstance(agents, "codex-work")?.key).toBe("native:codex");
});

it("hides every local Doubao preset from the switcher and capability rows by executable", () => {
  const hidden = provider("renamed", "acpRegistry");
  const second = provider("another-account", "acpRegistry");
  const other = provider("doubao", "acpRegistry");
  const agents = pageAgents([hidden, second, other], {
    [hidden.instanceId]: {
      driver: hidden.driver,
      config: { source: "local", commandPath: "/opt/doubao" },
    },
    [second.instanceId]: {
      driver: second.driver,
      config: { source: "local", commandPath: "C:\\bin\\Doubao.CMD" },
    },
    [other.instanceId]: {
      driver: other.driver,
      config: { source: "local", commandPath: "/opt/helper" },
    },
  });
  expect(agents.map((agent) => agent.provider.instanceId)).toEqual([other.instanceId]);
  const cached = {
    ...helperData,
    skills: [
      {
        name: "notes",
        kinds: [],
        differs: false,
        installs: [hidden, other].map(({ instanceId }) => ({
          instanceId,
          id: "notes",
          enabled: true,
          effectiveEnabled: true,
          editable: false,
          tokens: 1,
        })),
      },
    ],
  };
  expect(pageItems([cached], agents).skills[0]?.installs.map((install) => install.agent)).toEqual([
    "instance:doubao",
  ]);
});

it("drops agents that are off and merges an instance's report into the same rows", () => {
  const items = pageItems([data, helperData], pageAgents(providers, {}));
  expect(items.skills.map((item) => item.name)).toEqual(["notes", "pdf"]);
  expect(items.skills[1]?.installs.map((install) => install.agent)).toEqual([
    "native:claude",
    "native:codex",
    "instance:helper",
  ]);
  // Turned off on purpose still shows, with its switch.
  expect(items.skills[0]?.installs).toEqual([
    {
      agent: "instance:helper",
      enabled: false,
      active: false,
      tokens: 4,
      editable: true,
      target: { instanceId: helper, id: "notes" },
    },
  ]);
});

it("gives an instance's second server of one name its own row", () => {
  const items = pageItems([data, helperData], pageAgents(providers, {}));
  expect(items.mcpServers.map((item) => [item.key, item.installs.map((i) => i.agent)])).toEqual([
    ["figma", ["native:claude", "instance:helper"]],
    ["figma#1", ["instance:helper"]],
  ]);
  expect(setCapabilityInput("mcpServers", items.mcpServers[1]!.installs[0]!.target, false)).toEqual(
    { section: "mcpServers", instanceId: helper, id: "files/figma", enabled: false },
  );
  expect(setCapabilityInput("skills", items.skills[1]!.installs[0]!.target, true)).toEqual({
    section: "skills",
    kind: "claude",
    name: "pdf",
    enabled: true,
  });
});

it("sums only what is in effect and counts unknown costs apart", () => {
  const items = pageItems([data, helperData], pageAgents(providers, {}));
  expect(agentUsage(items, "native:claude")).toMatchObject({ total: 30, unknown: 1 });
  expect(agentUsage(items, "native:codex")).toMatchObject({ total: 0, unknown: 0 });
  // The server whose plugin is off stays switchable but costs nothing.
  expect(agentUsage(items, "instance:helper")).toMatchObject({ total: 406, unknown: 0 });
  expect(items.mcpServers[1]?.installs[0]).toMatchObject({ enabled: true, active: false });
});

it("offers built-ins the agent lacks, holding back what needs a CLI or an address", () => {
  const builtins: VibeBossBuiltins = {
    larkCli: false,
    items: [
      {
        id: "pdf",
        section: "skills",
        description: "",
        recommended: true,
        needs: "none",
        installs: [{ kind: "codex", state: "missing" }],
      },
      {
        id: "write-a-prd",
        section: "skills",
        description: "",
        recommended: true,
        needs: "none",
        installs: [{ kind: "codex", state: "missing" }],
      },
      {
        id: "lark-im",
        section: "skills",
        description: "",
        recommended: true,
        needs: "lark-cli",
        installs: [{ kind: "codex", state: "missing" }],
      },
      {
        id: "lark-mcp",
        section: "mcpServers",
        description: "",
        recommended: false,
        needs: "mcp-url",
        installs: [{ kind: "codex", state: "missing" }],
      },
    ],
  };
  const items = pageItems([data], pageAgents(providers, {}));
  expect(missingBuiltins(builtins, items.skills, "skills", "codex").map((b) => b.id)).toEqual([
    "write-a-prd",
    "lark-im",
  ]);
  expect(recommendedMissing(builtins, "codex")).toEqual(["pdf", "write-a-prd"]);
  expect(recommendedMissing({ ...builtins, larkCli: true }, "codex")).toContain("lark-im");
  expect(recommendedMissing(builtins, null)).toEqual([]);
});

const stdio: McpServerConfig = {
  enabled: true,
  transport: { type: "stdio", command: "npx", args: ["figma"], env: [] },
};
const http: McpServerConfig = {
  enabled: true,
  transport: { type: "http", url: "https://mcp.figma.com", headers: [] },
};

it("marks an agent's own copy only when it receives the unified one", () => {
  const agents = pageAgents(providers, {});
  const [claude, , helperAgent] = agents;
  const items = pageItems([data, helperData], agents);
  const figma = items.mcpServers[0]!;
  expect(unifiedMark(figma, claude, { figma: stdio })).toBe("duplicate");
  // ACP agents only get servers VibeBoss starts by command.
  expect(unifiedMark(figma, helperAgent, { figma: http })).toBeNull();
  expect(unifiedMark(figma, helperAgent, { figma: stdio })).toBe("duplicate");
  expect(unifiedMark(figma, claude, { figma: { ...stdio, enabled: false } })).toBeNull();
  const off = pageItems(
    [
      {
        ...data,
        mcpServers: [
          {
            ...data.mcpServers[0]!,
            installs: [{ kind: "claude", enabled: false, tokens: 9, editable: true }],
          },
        ],
      },
    ],
    agents,
  );
  expect(unifiedMark(off.mcpServers[0]!, claude, { figma: stdio })).toBe("unified");
  expect(unifiedMark(figma, claude, {})).toBeNull();
});

it("closes only the copies that receive the unified one and restores the ones left off", () => {
  const agents = pageAgents(providers, {});
  const figma = pageItems([data, helperData], agents).mcpServers[0]!;
  const viaUrl = promotionSplit(figma, agents, http.transport);
  expect(viaUrl.close.map((install) => install.agent)).toEqual(["native:claude"]);
  expect(viaUrl.keep.map((agent) => agent.key)).toEqual(["instance:helper"]);
  expect(promotionSplit(figma, agents, stdio.transport).close).toHaveLength(2);

  const closed = {
    ...figma,
    installs: figma.installs.map((install) => ({ ...install, enabled: false })),
  };
  expect(copiesToRestore(closed, agents, http.transport).map((i) => i.agent)).toEqual([
    "native:claude",
  ]);
  expect(copiesToRestore(closed, agents, stdio.transport)).toHaveLength(2);
  expect(copiesToRestore(figma, agents, stdio.transport)).toEqual([]);
  expect(copiesToRestore(undefined, agents, stdio.transport)).toEqual([]);
});

it("borrows a unified server's cost from an agent's own copy and adds it to the agent's usage", () => {
  const items = pageItems([data, helperData], pageAgents(providers, {}));
  expect(unifiedTokens(items.mcpServers, "figma")).toBe(400);
  expect(unifiedTokens(items.mcpServers, "github")).toBeNull();
  const usage = agentUsage(items, "native:claude", [
    { name: "figma", tokens: 400 },
    { name: "github", tokens: null },
  ]);
  expect(usage).toMatchObject({ total: 430, unified: 400, unknown: 2 });
  expect(usage.top[0]).toMatchObject({ unified: true, tokens: 400, item: { name: "figma" } });
});

it("promotes from the agents whose own config VibeBoss can read", () => {
  const agents = pageAgents(providers, {});
  const figma = pageItems([data, helperData], agents).mcpServers[0]!;
  const source = (driver: string, project?: string) => ({
    agent: driver,
    driver: driver as ProviderDriverKind,
    file: "~/.config",
    ...(project ? { project } : {}),
  });
  const found: Array<AgentMcpServer> = [
    {
      name: "figma",
      transport: http.transport,
      valuesToEnter: [],
      dropped: [],
      sources: [source("claudeAgent", "/repo")],
    },
    {
      name: "figma",
      transport: stdio.transport,
      valuesToEnter: [],
      dropped: [],
      sources: [source("claudeAgent")],
    },
    {
      name: "other",
      transport: stdio.transport,
      valuesToEnter: [],
      dropped: [],
      sources: [source("acpRegistry")],
    },
  ];
  const sources = promoteSources(figma, agents, found);
  expect(sources.map((entry) => [entry.agent.key, entry.server.transport?.type])).toEqual([
    ["native:claude", "stdio"],
  ]);
});

it("spots secret edits an undo can't take back", () => {
  const saved: McpServerConfig = {
    enabled: true,
    transport: {
      type: "stdio",
      command: "ctx",
      args: [],
      env: [
        { name: "KEY", value: "", sensitive: true, valueRedacted: true },
        { name: "TEAM", value: "${TEAM}", sensitive: false },
      ],
    },
  };
  const env = (variables: Array<object>) =>
    ({ ...saved, transport: { ...saved.transport, env: variables } }) as McpServerConfig;
  const keepKey = { name: "KEY", value: "", sensitive: true, valueRedacted: true };
  expect(
    secretsChanged(saved, env([keepKey, { name: "TEAM", value: "x", sensitive: false }])),
  ).toBe(false);
  expect(secretsChanged(saved, env([{ name: "KEY", value: "new", sensitive: true }]))).toBe(true);
  expect(secretsChanged(saved, env([]))).toBe(true);
});

it("offers both of Antigravity's files when they write a server differently, the CLI's first", () => {
  const agy = provider("antigravity", "antigravity");
  const agents = pageAgents([agy], {});
  const item = pageItems(
    [
      {
        skills: [],
        plugins: [],
        mcpServers: [
          {
            name: "figma",
            kinds: ["agy"],
            differs: false,
            installs: [{ kind: "agy", enabled: true, tokens: null, editable: true }],
          },
        ],
      },
    ],
    agents,
  ).mcpServers[0]!;
  const server = (args: Array<string>, file: string): AgentMcpServer => ({
    name: "figma",
    transport: { type: "stdio", command: "figma-mcp", args, env: [] },
    valuesToEnter: [],
    dropped: [],
    sources: [{ agent: "Antigravity", driver: "antigravity" as ProviderDriverKind, file }],
  });
  const both = promoteSources(item, agents, [
    server(["0.6"], "~/.gemini/config/mcp_config.json"),
    server(["0.5"], "~/.gemini/antigravity/mcp_config.json"),
  ]);
  expect(both.map(({ key, variant }) => [key, variant])).toEqual([
    ["native:agy", "cli"],
    ["native:agy#1", "app"],
  ]);
  const one = promoteSources(item, agents, [server(["0.6"], "~/.gemini/config/mcp_config.json")]);
  expect(one.map(({ key, variant }) => [key, variant])).toEqual([["native:agy", null]]);
});

it("refuses to count a value as there unless it's typed or still in the secret store", () => {
  const config = (env: Array<object>, enabled = true) =>
    ({ enabled, transport: { type: "stdio", command: "x", args: [], env } }) as McpServerConfig;
  const stored = config([{ name: "KEY", value: "", sensitive: true, valueRedacted: true }]);
  // Saved as it is now: the store holds KEY.
  expect(missingValues(stored, stored)).toEqual([]);
  // An old undo's copy after a removal: it says KEY is stored, the saved server no longer has it.
  const broughtBack = heldOff(stored, undefined);
  expect(missingValues(stored, broughtBack)).toEqual(["KEY"]);
  expect(missingValues(stored, undefined)).toEqual(["KEY"]);
  // Unticking "sensitive" leaves an empty value missing all the same.
  expect(missingValues(config([{ name: "KEY", value: "", sensitive: false }]), undefined)).toEqual([
    "KEY",
  ]);
  expect(
    missingValues(
      config([
        { name: "TYPED", value: "abc", sensitive: false },
        { name: "REF", value: "${TEAM}", sensitive: false },
      ]),
      undefined,
    ),
  ).toEqual([]);
  // A renamed variable finds its stored value under the old name.
  const renamed = config([
    {
      name: "API_KEY",
      value: "",
      sensitive: true,
      valueRedacted: true,
      storedAs: { server: "x", variable: "KEY" },
    },
  ]);
  expect(missingValues(renamed, stored)).toEqual([]);

  expect(broughtBack).toEqual(config([{ name: "KEY", value: "", sensitive: true }], false));
});

it("doesn't count a stored secret once the connection changes", () => {
  const stdio: McpServerConfig = {
    enabled: true,
    transport: {
      type: "stdio",
      command: "x",
      args: [],
      env: [{ name: "KEY", value: "", sensitive: true, valueRedacted: true }],
    },
  };
  const http: McpServerConfig = {
    enabled: true,
    transport: {
      type: "http",
      url: "https://x.example/mcp",
      headers: [{ name: "KEY", value: "", sensitive: true, valueRedacted: true }],
    },
  };
  // Command to URL: the header claims the variable's stored value, which it can't reach.
  expect(missingValues(http, stdio)).toEqual(["KEY"]);
  // URL to command, the other way round.
  expect(missingValues(stdio, http)).toEqual(["KEY"]);
  expect(missingValues(http, http)).toEqual([]);
});

it("places MCP start failures on the rows that name them", () => {
  const failures = [
    { name: "lark", instanceId: "codex" },
    { name: "lark", instanceId: "claudeAgent" },
    { name: "github", instanceId: "claudeAgent" },
    { name: "github", instanceId: "codex" },
    { name: "project-only", instanceId: "codex" },
  ];
  const placed = mcpFailurePlacement(failures, ["lark"], ["github"], {
    instanceIds: ["claudeAgent"],
  });
  expect(placed.unified.get("lark")?.map((f) => f.instanceId)).toEqual(["codex", "claudeAgent"]);
  expect(placed.agent.get("github")).toEqual([{ name: "github", instanceId: "claudeAgent" }]);
  expect(placed.unmatched).toEqual([{ name: "project-only", instanceId: "codex" }]);
  expect(mcpFailurePlacement(failures, [], ["github"], undefined).agent.size).toBe(0);
});
