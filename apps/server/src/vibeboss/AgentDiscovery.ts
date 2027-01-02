import {
  ProviderDriverKind,
  ProviderInstanceId,
  vibebossNativeAgents,
  type ProviderInstanceConfig,
} from "@t3tools/contracts/providerInstance";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { DOUBAO_MAC_COMMAND, DOUBAO_WINDOWS_COMMAND } from "@t3tools/shared/VibeBossDoubao";
import { npmNodeShimScript } from "@t3tools/shared/VibeBossNpmNodeShim";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { expandLocalCommandPath, resolveCommandPaths, setWindowsPath } from "@t3tools/shared/shell";
import {
  acpCliPresetConfig,
  isAcpCliPreset,
  vendorCliInstallDirectories,
} from "@t3tools/shared/vendorCliInstall";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

interface Agent {
  readonly id: string;
  readonly name: string;
  readonly commands: readonly string[];
  readonly posix?: readonly string[];
  readonly windows?: readonly string[];
  readonly aliases?: readonly string[];
  // Ordinary command names must resolve inside a vendor installation or an identified package.
  readonly verify?: { packages?: readonly string[]; roots?: readonly string[] };
}

const presets: readonly Agent[] = [
  {
    id: "trae",
    name: "TRAE CLI",
    commands: ["traecli", "traex"],
    windows: ["%LOCALAPPDATA%/Programs/TraeCLI/bin"],
  },
  {
    id: "workbuddy",
    name: "WorkBuddy",
    commands: ["codebuddy", "codebuddy-code", "cbc"],
    aliases: ["codebuddy-code"],
    windows: ["%LOCALAPPDATA%/codebuddy/bin"],
  },
  { id: "deepseek", name: "DeepSeek Harness", commands: ["dsh"] },
  {
    id: "qoder-cn",
    name: "Qoder CN",
    commands: ["qodercn", "qoderclicn"],
    posix: ["~/.qoder-cn/entry"],
  },
  { id: "cxb", name: "程小帮", commands: ["cxb"] },
  { id: "doubao", name: "Doubao Work", commands: ["doubao"] },
];

// Only installed commands belong here. ACP Registry supplies the launch args and env for its IDs.
const agents: readonly Agent[] = [
  ...presets,
  { id: "auggie", name: "Auggie", commands: ["auggie"] },
  {
    id: "autohand",
    name: "Autohand",
    commands: ["autohand", "autohand-code"],
    windows: ["%LOCALAPPDATA%/autohand"],
  },
  { id: "bob", name: "IBM Bob", commands: ["bob"], verify: { packages: ["@ibm/bob"] } },
  { id: "cline", name: "Cline", commands: ["cline"] },
  {
    id: "cortex-code",
    name: "Cortex Code",
    commands: ["cortex"],
    windows: ["%LOCALAPPDATA%/cortex"],
    verify: { roots: ["%LOCALAPPDATA%/cortex", "~/.snowflake/cortex"] },
  },
  { id: "corust-agent", name: "Corust", commands: ["corust-agent-acp"] },
  { id: "crow-cli", name: "Crow", commands: ["crow-cli"] },
  {
    id: "cursor",
    name: "Cursor",
    commands: ["cursor-agent"],
    verify: { roots: ["~/.local/share/cursor-agent", "%LOCALAPPDATA%/cursor-agent"] },
  },
  { id: "deepagents", name: "DeepAgents", commands: ["deepagents-acp"] },
  { id: "devin", name: "Devin", commands: ["devin"], windows: ["%LOCALAPPDATA%/devin/cli/bin"] },
  {
    id: "dimcode",
    name: "DimCode",
    commands: ["dimcode", "dim"],
    verify: { packages: ["dimcode"] },
  },
  { id: "dirac", name: "Dirac", commands: ["dirac"], verify: { packages: ["dirac-cli"] } },
  {
    id: "factory-droid",
    name: "Factory Droid",
    commands: ["droid"],
    windows: ["~/bin"],
    verify: { packages: ["droid"], roots: ["~/.factory"] },
  },
  { id: "fast-agent", name: "Fast Agent", commands: ["fast-agent-acp"] },
  { id: "gemini", name: "Gemini CLI", commands: ["gemini"] },
  {
    id: "github-copilot-cli",
    name: "GitHub Copilot",
    commands: ["copilot"],
  },
  {
    id: "gitlab-duo",
    name: "GitLab Duo",
    commands: ["duo"],
    windows: ["%LOCALAPPDATA%/Programs/Duo"],
    verify: { roots: ["%LOCALAPPDATA%/Programs/Duo", "~/.local/share/gitlab-duo"] },
  },
  { id: "glm-acp-agent", name: "GLM ACP Agent", commands: ["glm-acp-agent"] },
  {
    id: "goose",
    name: "Goose",
    commands: ["goose"],
    windows: ["~/goose"],
    verify: {
      roots: ["~/goose"],
    },
  },
  {
    id: "grok-build",
    name: "Grok Build",
    commands: ["grok"],
    posix: ["~/.grok/bin"],
    windows: ["~/.grok/bin"],
    verify: { packages: ["@xai-official/grok"], roots: ["~/.grok"] },
  },
  {
    id: "harn",
    name: "Harn",
    commands: ["harn"],
    posix: ["~/bin", "~/.harn/bin"],
    verify: { roots: ["~/.harn"] },
  },
  { id: "junie", name: "Junie", commands: ["junie"] },
  {
    id: "kilo",
    name: "Kilo",
    commands: ["kilo", "kilocode"],
    posix: ["~/.kilo/bin"],
    windows: ["~/.kilo/bin"],
  },
  { id: "kimchi", name: "Kimchi", commands: ["kimchi"], windows: ["%LOCALAPPDATA%/Kimchi/bin"] },
  {
    id: "kimi-code",
    name: "Kimi Code",
    commands: ["kimi"],
    aliases: ["kimi"],
    posix: ["~/.kimi-code/bin"],
    windows: ["~/.kimi-code/bin"],
    verify: { packages: ["@moonshot-ai/kimi-code"], roots: ["~/.kimi-code/bin"] },
  },
  { id: "kiro", name: "Kiro", commands: ["kiro-cli"] },
  {
    id: "minimax-code",
    name: "MiniMax Code",
    commands: ["mcode"],
    posix: ["~/.minimax-code/bin"],
    windows: ["~/.minimax-code"],
  },
  { id: "minion-code", name: "Minion Code", commands: ["minion-code"] },
  { id: "mistral-vibe", name: "Mistral Vibe", commands: ["vibe-acp"] },
  {
    id: "muse-code",
    name: "Muse Code",
    commands: ["muse"],
    windows: ["%LOCALAPPDATA%/Programs/muse"],
    verify: { roots: ["%LOCALAPPDATA%/Programs/muse", "~/.muse"] },
  },
  {
    id: "nova",
    name: "Nova",
    commands: ["nova", "compass"],
    verify: { packages: ["@compass-ai/nova"] },
  },
  {
    id: "opencode",
    name: "OpenCode",
    commands: ["opencode"],
    aliases: ["opencode-v2"],
    posix: ["~/.opencode/bin"],
    windows: ["~/.opencode/bin"],
  },
  {
    id: "poolside",
    name: "Poolside",
    commands: ["pool"],
    windows: ["%LOCALAPPDATA%/Programs/pool/bin"],
    verify: { roots: ["%LOCALAPPDATA%/Programs/pool", "~/.poolside"] },
  },
  {
    id: "qoder",
    name: "Qoder CLI (International)",
    commands: ["qodercli", "qoder"],
    posix: ["~/.qoder/entry"],
  },
  {
    id: "qwen-code",
    name: "Qwen Code",
    commands: ["qwen"],
    windows: ["%LOCALAPPDATA%/qwen-code/bin"],
  },
  {
    id: "sigit",
    name: "siGit",
    commands: ["sigit"],
    posix: ["~/.cargo/bin"],
    windows: ["~/.cargo/bin"],
  },
  { id: "stakpak", name: "Stakpak", commands: ["stakpak"] },
  {
    id: "vtcode",
    name: "VT Code",
    commands: ["vtcode"],
    posix: ["~/.cargo/bin"],
    windows: ["~/.cargo/bin"],
  },
  {
    id: "pi",
    name: "Pi",
    commands: ["pi"],
    aliases: ["pi-acp"],
    posix: ["~/.pi/agent/bin"],
    windows: ["~/.pi/agent/bin"],
    verify: {
      packages: ["@earendil-works/pi-coding-agent", "@mariozechner/pi-coding-agent"],
      roots: ["~/.pi/agent/bin"],
    },
  },
];

export function installedAgentId(instance: ProviderInstanceConfig) {
  const config = Predicate.isReadonlyObject(instance.config) ? instance.config : {};
  if (instance.driver !== "acpRegistry") {
    return vibebossNativeAgents.get(instance.driver)?.[0];
  }
  const key = config.agentId;
  if (config.source !== "local" && typeof key === "string" && key.trim()) {
    return agents.find((agent) => agent.id === key.trim() || agent.aliases?.includes(key.trim()))
      ?.id;
  }
  if (typeof config.commandPath !== "string") return undefined;
  const command = config.commandPath
    .trim()
    .split(/[\\/]/u)
    .at(-1)
    ?.replace(/\.(exe|cmd|bat)$/iu, "")
    .toLowerCase();
  return agents.find((agent) => command && agent.commands.includes(command))?.id;
}

export interface InstalledAgent {
  readonly id: string;
  readonly instance: ProviderInstanceConfig;
}

export function mergeInstalledAgents(current: ServerSettings, found: readonly InstalledAgent[]) {
  const providerInstances = { ...current.providerInstances };
  const history = { ...current.vibebossAgentDiscovery };
  let changed = false;
  for (const instance of Object.values(providerInstances)) {
    const id = installedAgentId(instance);
    if (!id || Object.hasOwn(history, id)) continue;
    history[id] = null;
    changed = true;
  }
  for (const { id, instance } of found) {
    if (Object.hasOwn(history, id)) continue;
    // When displayName is the driver's label, clients show the account id as words.
    const base =
      instance.driver === "acpRegistry"
        ? "acpRegistry_" + id.replaceAll("-", "_")
        : instance.driver;
    let key = base;
    for (let suffix = 2; Object.hasOwn(providerInstances, key); suffix++) key = base + "_" + suffix;
    const instanceId = ProviderInstanceId.make(key);
    history[id] = instanceId;
    providerInstances[instanceId] = instance;
    changed = true;
  }
  return changed ? { ...current, providerInstances, vibebossAgentDiscovery: history } : current;
}

export function rememberRemovedAgent(current: ServerSettings, id: ProviderInstanceId) {
  const instance = current.providerInstances[id];
  const key = instance && installedAgentId(instance);
  const history = current.vibebossAgentDiscovery;
  const owned = Object.keys(history).find((agent) => history[agent] === id);
  const removed = owned ?? (key && !Object.hasOwn(history, key) ? key : undefined);
  return removed
    ? { ...current, vibebossAgentDiscovery: { ...history, [removed]: null } }
    : current;
}

const decodePackage = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ name: Schema.String })),
);

const verified = Effect.fn("AgentDiscovery.verified")(function* (
  agent: Agent,
  file: string,
  expand: (value: string) => string,
) {
  if (!agent.verify) return true;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const real = yield* fs.realPath(file).pipe(Effect.orElseSucceed(() => undefined));
  if (!real) return false;
  if (
    agent.verify.roots?.some((root) => {
      const dir = expand(root);
      return path.isAbsolute(dir) && real.startsWith(dir + path.sep);
    })
  )
    return true;

  let target = real;
  if (/\.cmd$/iu.test(real)) {
    const shim = yield* fs.readFileString(real).pipe(Effect.orElseSucceed(() => ""));
    const script = npmNodeShimScript(shim);
    if (!script) return false;
    target = path.join(path.dirname(real), script);
  }
  for (const name of agent.verify.packages ?? []) {
    const root = path.join("node_modules", name);
    const index = target.lastIndexOf(path.sep + root + path.sep);
    if (index < 0) continue;
    const manifest = path.join(target.slice(0, index), root, "package.json");
    const pkg = yield* fs.readFileString(manifest).pipe(
      Effect.map(decodePackage),
      Effect.orElseSucceed(() => undefined),
    );
    if (pkg?._tag === "Some" && pkg.value.name === name) return true;
  }
  return false;
});

const acp = ProviderDriverKind.make("acpRegistry");
function installed(agent: Agent, commandPath: string, platform: NodeJS.Platform) {
  const id = agent.id;
  const nativeDriver = native.some((item) => item.id === id)
    ? id
    : [...vibebossNativeAgents].find(([, ids]) => ids.includes(id))?.[0];
  const config = nativeDriver
    ? { binaryPath: commandPath }
    : isAcpCliPreset(id)
      ? { ...acpCliPresetConfig(id, platform), commandPath }
      : id === "doubao" || id === "sigit" || id === "cxb"
        ? {
            source: "local",
            commandPath,
            commandArgs: id === "cxb" ? ["acp"] : id === "doubao" ? ["acp", "serve"] : ["--acp"],
          }
        : { source: "registry", agentId: id, distribution: "auto", commandPath };
  return {
    id,
    instance: {
      driver: nativeDriver ? ProviderDriverKind.make(nativeDriver) : acp,
      enabled: true,
      displayName: agent.name,
      config,
    },
  } satisfies InstalledAgent;
}

const native = [
  { id: "claudeAgent", name: "Claude", commands: ["claude"] },
  { id: "codex", name: "Codex", commands: ["codex"] },
  { id: "antigravity", name: "Antigravity", commands: ["agy"] },
] as const;

export const findInstalledAgents = Effect.fn("AgentDiscovery.findInstalledAgents")(function* (
  environment: NodeJS.ProcessEnv,
  history: ServerSettings["vibebossAgentDiscovery"],
  checkDeepSeek: (env: NodeJS.ProcessEnv) => Effect.Effect<boolean>,
  readOnly: boolean,
  group?: "deepseek" | "others",
) {
  const platform = yield* HostProcess.Platform;
  const path = yield* Path.Path;
  const win = platform === "win32";
  const home =
    (win ? environment.USERPROFILE : environment.HOME) || (yield* HostProcess.HomeDirectory);
  const expand = (value: string) =>
    expandLocalCommandPath(value, environment, platform, home, path);
  const delimiter = win ? ";" : ":";
  const bins = (environment.PATH ?? "")
    .split(delimiter)
    .filter(
      (dir) =>
        path.isAbsolute(dir) &&
        !/(?:^|[\\/])(?:agent-cli-guard|node_modules[\\/]\.bin)[\\/]?$/iu.test(dir),
    );
  const common = [...bins, expand("~/.local/bin"), ...(!win ? [expand("~/.npm-global/bin")] : [])];
  const nativeDirs = vendorCliInstallDirectories({ platform, home, env: environment });
  const doubao = win
    ? DOUBAO_WINDOWS_COMMAND
    : platform === "darwin"
      ? DOUBAO_MAC_COMMAND
      : path.join(
          environment.XDG_DATA_HOME || path.join(home, ".local/share"),
          "doubao_cli/app/current/doubao",
        );
  const candidates: readonly Agent[] = readOnly ? [...agents, ...native] : agents;
  const matches = yield* Effect.forEach(
    candidates,
    Effect.fn("AgentDiscovery.find")(function* (agent: Agent) {
      const id = agent.id;
      if (group && (group === "deepseek") !== (id === "deepseek")) return;
      if (Object.hasOwn(history, id)) return;
      if (id === "deepseek" && (win || platform === "darwin")) {
        const env = { ...environment, PATH: [...new Set(common)].join(delimiter) };
        if (win) setWindowsPath(env, env.PATH);
        // Verify the same preset that will be saved, including a managed or desktop runtime.
        return (yield* checkDeepSeek(env)) ? installed(agent, "dsh", platform) : undefined;
      }
      const preset = isAcpCliPreset(id) ? acpCliPresetConfig(id, platform).commandPath : undefined;
      const extra = (win ? agent.windows : agent.posix)?.map(expand) ?? [];
      const dirs =
        id === "doubao"
          ? [path.dirname(expand(doubao)), ...common]
          : [...common, ...extra, ...(readOnly ? nativeDirs : [])];
      const env = { ...environment, PATH: [...new Set(dirs)].join(delimiter) };
      if (win) setWindowsPath(env, env.PATH);
      for (const command of agent.commands) {
        const candidate =
          command === "cbc"
            ? { ...agent, verify: { packages: ["@tencent-ai/codebuddy-code"] } }
            : agent;
        const paths = yield* resolveCommandPaths(command, { env, until: () => !candidate.verify });
        for (const file of paths) {
          if (win && id === "doubao" && !/\.exe$/iu.test(file)) continue;
          if (!(yield* verified(candidate, file, expand))) continue;
          // Preserve the exact preset only when it resolves to the same program.
          const standard =
            preset &&
            (expand(preset) === file || (preset === command && bins.includes(path.dirname(file))));
          return installed(agent, !readOnly && standard ? preset : file, platform);
        }
      }
    }),
    { concurrency: 4 },
  );
  return matches.filter(Predicate.isNotUndefined);
});
