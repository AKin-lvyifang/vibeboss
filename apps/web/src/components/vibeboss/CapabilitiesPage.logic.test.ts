import type { ServerProvider, VibeBossBuiltins, VibeBossCapabilities } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import {
  agentForInstance,
  agentUsage,
  missingBuiltins,
  pageAgents,
  pageItems,
  recommendedMissing,
} from "./CapabilitiesPage.logic";

const provider = (instanceId: string, driver: string, skills: Array<object> = []) =>
  ({ instanceId, driver, enabled: true, skills }) as unknown as ServerProvider;

const providers = [
  provider("claudeAgent", "claudeAgent"),
  provider("codex", "codex"),
  provider("codex-work", "codex"),
  provider("doubao", "acpRegistry", [
    { name: "lark-im", description: "飞书消息", enabled: true },
    { name: "hidden", enabled: false },
  ]),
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

it("lists one agent per config and maps a second account to it", () => {
  const agents = pageAgents(providers);
  expect(agents.map((agent) => agent.key)).toEqual(["claude", "codex", "doubao"]);
  expect(agentForInstance(agents, "codex-work")?.key).toBe("codex");
});

it("drops agents that are off and adds read-only skills other agents report", () => {
  const items = pageItems(data, pageAgents(providers));
  expect(items.skills.map((item) => item.name)).toEqual(["lark-im", "pdf"]);
  expect(items.skills[0]?.installs).toEqual([
    { agent: "doubao", enabled: true, tokens: 6, editable: false },
  ]);
});

it("sums only what is on and counts unknown costs apart", () => {
  const items = pageItems(data, pageAgents(providers));
  expect(agentUsage(items, "claude")).toMatchObject({ total: 30, unknown: 1 });
  expect(agentUsage(items, "codex")).toMatchObject({ total: 0, unknown: 0 });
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
  const items = pageItems(data, pageAgents(providers));
  expect(missingBuiltins(builtins, items.skills, "skills", "codex").map((b) => b.id)).toEqual([
    "write-a-prd",
  ]);
  expect(recommendedMissing(builtins, "codex")).toEqual(["pdf", "write-a-prd"]);
  expect(recommendedMissing({ ...builtins, larkCli: true }, "codex")).toContain("lark-im");
  expect(recommendedMissing(builtins, null)).toEqual([]);
});
