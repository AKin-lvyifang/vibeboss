import type {
  ProviderInstanceId,
  ServerProvider,
  VibeBossBuiltins,
  VibeBossCapabilities,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import {
  agentForInstance,
  agentUsage,
  missingBuiltins,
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
