import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ServerSettings } from "@t3tools/contracts/settings";
import type { MarketTargetKind } from "@t3tools/contracts/vibeboss";
import * as Predicate from "effect/Predicate";
import { compareSemverVersions, parseSemver } from "../semver.ts";

export const marketTargetNames = {
  claude: "Claude",
  codex: "Codex",
  agy: "Antigravity",
  hermes: "Hermes",
  trae: "TRAE CLI",
  bob: "IBM Bob",
  "cortex-code": "Cortex Code",
  harn: "Harn",
  kimchi: "Kimchi",
  "minion-code": "Minion Code",
  sigit: "siGit",
  stakpak: "Stakpak",
} satisfies Record<MarketTargetKind, string>;

interface Agent {
  id: string;
  kind: MarketTargetKind;
  label: string;
  minimum?: string;
}

const drivers = new Map<string, Agent>();
const registry = new Map<string, Agent>();
const commands = new Map<string, Agent>();

function register(
  id: string,
  label: string,
  local: readonly string[],
  options: {
    kind?: MarketTargetKind;
    drivers?: readonly string[];
    aliases?: readonly string[];
    minimum?: string;
  } = {},
) {
  const agent = {
    id,
    label,
    kind: options.kind ?? "codex",
    ...(options.minimum ? { minimum: options.minimum } : {}),
  };
  for (const driver of options.drivers ?? []) drivers.set(driver, agent);
  for (const key of [id, ...(options.aliases ?? [])]) registry.set(key, agent);
  for (const command of local) commands.set(command, agent);
}

register("claude-acp", marketTargetNames.claude, ["claude", "claude-agent-acp"], {
  kind: "claude",
  drivers: ["claudeAgent"],
});
register("antigravity-acp", marketTargetNames.agy, ["agy"], {
  kind: "agy",
  drivers: ["antigravity"],
});
register("codex-acp", marketTargetNames.codex, ["codex", "codex-acp"], { drivers: ["codex"] });
register("opencode", "OpenCode", ["opencode"], { drivers: ["opencode"], aliases: ["opencode-v2"] });
register("gemini", "Gemini CLI", ["gemini"]);
register("github-copilot-cli", "GitHub Copilot", ["copilot"], { drivers: ["githubCopilot"] });
register("pi-acp", "Pi", ["pi", "pi-acp"], { drivers: ["pi"], aliases: ["pi"] });
// The native cursor driver runs Grok Build. Registry cursor still launches cursor-agent.
register("grok-build", "Grok Build", ["grok"], { drivers: ["cursor", "grok"] });
register("cursor", "Cursor", ["cursor-agent"]);
register("muse-code", "Muse Code", ["muse"], { drivers: ["muse"] });
register("kiro", "Kiro", ["kiro-cli"], { drivers: ["kiro"], minimum: "3.7.1" });
register("codebuddy-code", "WorkBuddy", ["codebuddy", "codebuddy-code", "cbc"], {
  aliases: ["workbuddy"],
  minimum: "2.192.0",
});
register("kimi-code", "Kimi Code", ["kimi", "kimi-code"]);
register("qoder", "Qoder", ["qodercli", "qoder"]);
register("qoder-cn", "Qoder CN", ["qodercn", "qoderclicn"]);
register("qwen-code", "Qwen Code", ["qwen", "qwen-code"]);
register("deepseek", "DeepSeek Harness", ["dsh"]);
register("amp-acp", "Amp", ["amp", "amp-acp"]);
register("auggie", "Auggie", ["auggie"]);
register("autohand", "Autohand", ["autohand", "autohand-code"]);
register("cline", "Cline", ["cline"]);
register("crow-cli", "Crow", ["crow-cli"]);
register("devin", "Devin", ["devin"]);
register("dirac", "Dirac", ["dirac"]);
register("factory-droid", "Factory Droid", ["droid"]);
register("gitlab-duo", "GitLab Duo", ["duo"]);
register("goose", "Goose", ["goose"]);
register("junie", "Junie", ["junie"]);
register("kilo", "Kilo", ["kilo", "kilocode"]);
register("minimax-code", "MiniMax Code", ["mcode"]);
register("mistral-vibe", "Mistral Vibe", ["vibe-acp", "vibe"]);
register("poolside", "Poolside", ["pool"]);
register("vtcode", "VT Code", ["vtcode"]);

const independent = {
  hermes: ["hermes", "hermes-agent"],
  trae: ["traecli", "traex"],
  bob: ["bob"],
  "cortex-code": ["cortex"],
  harn: ["harn"],
  kimchi: ["kimchi"],
  "minion-code": ["minion-code"],
  sigit: ["sigit"],
  stakpak: ["stakpak"],
};
for (const kind of Object.keys(independent) as (keyof typeof independent)[]) {
  register(kind, marketTargetNames[kind], independent[kind], { kind });
}

function resolveAgent(driver: string, config: unknown) {
  if (driver !== "acpRegistry") return drivers.get(driver);
  if (!Predicate.isReadonlyObject(config)) return undefined;
  if (config.source !== "local") {
    return typeof config.agentId === "string" ? registry.get(config.agentId.trim()) : undefined;
  }
  if (typeof config.commandPath !== "string") return undefined;
  const file = config.commandPath.trim().split(/[\\/]/u).at(-1);
  return file ? commands.get(file.replace(/\.(exe|cmd|bat)$/iu, "").toLowerCase()) : undefined;
}

type Member = { id: string; label: string; instanceIds: ProviderInstanceId[] };
export type MarketAgentGroup = {
  key: string;
  members: Member[];
} & ({ kind: MarketTargetKind; reason: null } | { kind: null; reason: "unknown" | "update" });

export function marketAgentGroups(
  providers: readonly ServerProvider[],
  instances: ServerSettings["providerInstances"],
): MarketAgentGroup[] {
  const groups = new Map<string, MarketAgentGroup>();
  for (const provider of providers) {
    const { instanceId, driver } = provider;
    if (!provider.enabled) continue;
    const instance = instances[instanceId];
    const agent = resolveAgent(driver, instance?.config);
    const version = provider.version ?? provider.installedVersion;
    const old =
      agent?.minimum &&
      version &&
      parseSemver(version) &&
      compareSemverVersions(version, agent.minimum) < 0;
    const id = agent?.id ?? instanceId;
    const key = !agent ? "instance:" + instanceId : old ? "update:" + id : agent.kind;
    const group: MarketAgentGroup = groups.get(key) ?? {
      key,
      members: [],
      ...(agent && !old
        ? { kind: agent.kind, reason: null }
        : { kind: null, reason: agent ? "update" : "unknown" }),
    };
    const member = group.members.find((m) => m.id === id);
    if (member) member.instanceIds.push(instanceId);
    else
      group.members.push({
        id,
        label: agent?.label ?? provider.displayName ?? instance?.displayName ?? instanceId,
        instanceIds: [instanceId],
      });
    groups.set(key, group);
  }
  return [...groups.values()];
}
