import type { ExecutionEnvironmentPlatformOs } from "@t3tools/contracts/environment";
import {
  type ProviderInstanceConfig,
  ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import { acpCliPresetConfig, vendorCliInstallCommand } from "@t3tools/shared/vendorCliInstall";
import { DOUBAO_MAC_COMMAND, DOUBAO_WINDOWS_COMMAND } from "@t3tools/shared/VibeBossDoubao";
import { msg } from "gt-react";
import { m } from "../../i18n/messages";
import { DeepSeekIcon, DoubaoIcon, type Icon, TraeIcon, WorkBuddyIcon } from "../Icons";
import type { LocalAgentSetup } from "./localAgentSetup";
import { qoderCnPreset } from "./VibeBossCnAgents";

/** Local ACP agents VibeBoss lists beside the ACP Registry; they launch an installed CLI. */
export interface AcpLocalPreset {
  readonly id: string;
  readonly name: string;
  /** Other names people search for, such as the Chinese product name. */
  readonly aliases: ReadonlyArray<string>;
  readonly description: () => string;
  readonly website: string;
  readonly commandPath: string;
  readonly windowsCommandPath?: string;
  readonly commandArgs: ReadonlyArray<string>;
  readonly Icon: Icon;
  readonly setup?: LocalAgentSetup;
}

export const ACP_LOCAL_PRESETS: ReadonlyArray<AcpLocalPreset> = [
  {
    id: "doubao",
    name: "Doubao Work",
    aliases: ["豆包工作"],
    description: () => m(msg`Doubao CLI for your Lark calendar, tasks and docs`),
    website: "https://www.npmjs.com/package/@bytedance/doubao-cli",
    commandPath: DOUBAO_MAC_COMMAND,
    windowsCommandPath: DOUBAO_WINDOWS_COMMAND,
    commandArgs: ["acp", "serve"],
    // A getter: Icons can still be loading when this module runs (lib/utils reaches it in a cycle).
    get Icon() {
      return DoubaoIcon;
    },
  },
  {
    id: "trae",
    name: "TRAE CLI",
    aliases: ["Trae", "traecli", "traex"],
    description: () => m(msg`TRAE's terminal coding agent`),
    website: "https://docs.trae.cn/cli_acp",
    // Where the official install script puts it.
    commandPath: "~/.local/bin/traecli",
    commandArgs: ["acp", "serve"],
    setup: {
      kind: "trae",
      installUrl: "https://docs.trae.cn/cli_get-started-with-trae-cli-2",
      signInUrl: "https://docs.trae.cn/cli_get-started-with-trae-cli-2",
      posixInstall: 'sh -c "$(curl -fsSL https://trae.cn/trae-cli/install_v2.sh)"',
      windowsInstall: "irm https://trae.cn/trae-cli/install_v2.ps1 | iex",
      windowsInstallPath: acpCliPresetConfig("trae", "win32").commandPath,
    },
    get Icon() {
      return TraeIcon;
    },
  },
  {
    id: "workbuddy",
    name: "WorkBuddy",
    aliases: ["CodeBuddy", "codebuddy", "腾讯"],
    description: () => m(msg`Tencent's agent for office work and code`),
    website: "https://www.workbuddy.ai/docs/cli/acp",
    // npm, Homebrew and the native installer each put it somewhere else; rely on PATH.
    commandPath: "codebuddy",
    commandArgs: ["--acp"],
    setup: {
      kind: "workbuddy",
      installUrl: "https://www.workbuddy.ai/docs/zh/cli/installation",
      signInUrl: "https://www.workbuddy.ai/docs/cli/quickstart",
      posixInstall: "npm install -g @tencent-ai/codebuddy-code",
      windowsInstall: "irm https://www.codebuddy.cn/cli/install.ps1 | iex",
      windowsInstallPath: "~/AppData/Local/codebuddy/bin/codebuddy.exe",
    },
    get Icon() {
      return WorkBuddyIcon;
    },
  },
  {
    id: "deepseek",
    name: "DeepSeek Harness",
    aliases: ["dsh", "DeepSeek", "深度求索"],
    description: () => m(msg`DeepSeek's official agent harness`),
    website: "https://github.com/deepseek-ai/deepseek-harness",
    // npm's global bin is on PATH; on Windows it resolves to an npm shim the server runs with Node.
    commandPath: "dsh",
    // The built-in ACP profile. Third-party ACP plugins break it with a second server.
    commandArgs: ["--profile", "acp"],
    setup: {
      kind: "deepseek",
      installUrl: "https://www.npmjs.com/package/@deepseek-ai/dsh",
      signInUrl: "https://github.com/deepseek-ai/deepseek-harness",
      posixInstall: vendorCliInstallCommand("deepseek", "darwin"),
      windowsInstall: vendorCliInstallCommand("deepseek", "windows"),
      windowsInstallPath: "dsh",
      // dsh has no CLI sign-in; its web UI signs in and saves credentials the ACP profile reads.
      signInArgs: "web",
      apiKey: {
        environmentVariable: "DEEPSEEK_API_KEY",
        url: "https://platform.deepseek.com/api_keys",
      },
    },
    get Icon() {
      return DeepSeekIcon;
    },
  },
  qoderCnPreset,
];

export function acpLocalPresetCommand(
  preset: AcpLocalPreset,
  platform: ExecutionEnvironmentPlatformOs | undefined,
) {
  return platform === "windows"
    ? (preset.windowsCommandPath ?? preset.setup?.windowsInstallPath ?? preset.commandPath)
    : preset.commandPath;
}

/** The id of a local ACP instance that launches this preset, if one is configured. */
export function acpLocalPresetInstanceId(
  providerInstances: Readonly<Record<string, ProviderInstanceConfig>>,
  presetId: string,
): ProviderInstanceId | undefined {
  const entry = Object.entries(providerInstances).find(
    ([, instance]) => acpLocalPresetForInstance(instance)?.id === presetId,
  );
  return entry ? ProviderInstanceId.make(entry[0]) : undefined;
}

export function acpLocalPresetForInstance(instance: ProviderInstanceConfig | undefined) {
  const config = instance?.config as Readonly<Record<string, unknown>> | undefined;
  return instance?.driver === "acpRegistry" &&
    config?.source === "local" &&
    typeof config.commandPath === "string"
    ? acpLocalPresetForCommand(config.commandPath)
    : undefined;
}

const PRESET_ICON_KEY_PREFIX = "vibeboss-preset:";

/** The preset a local command launches, matched by executable name so hand-made instances count too. */
export function acpLocalPresetForCommand(commandPath: string | null | undefined) {
  const executable = (commandPath ?? "").trim().split(/[\\/]/).pop() ?? "";
  const name = executable.replace(/\.(?:exe|cmd|bat)$/i, "").toLowerCase();
  return ACP_LOCAL_PRESETS.find(
    (preset) =>
      preset.commandPath.split("/").pop()?.toLowerCase() === name ||
      (preset.id === "trae" && name === "traex") ||
      (preset.id === "workbuddy" && (name === "codebuddy-code" || name === "cbc")) ||
      (preset.id === "qoder-cn" && name === "qoderclicn"),
  );
}

/** Icon key carried in a local instance's acpRegistryAgentId slot. */
export function acpLocalPresetIconKey(commandPath: string | null | undefined): string | undefined {
  const preset = acpLocalPresetForCommand(commandPath);
  return preset ? `${PRESET_ICON_KEY_PREFIX}${preset.id}` : undefined;
}

export function acpLocalPresetForIconKey(key: string | undefined): AcpLocalPreset | undefined {
  if (!key?.startsWith(PRESET_ICON_KEY_PREFIX)) return undefined;
  const id = key.slice(PRESET_ICON_KEY_PREFIX.length);
  return ACP_LOCAL_PRESETS.find((preset) => preset.id === id);
}

export function matchesAcpLocalPreset(preset: AcpLocalPreset, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return [preset.id, preset.name, ...preset.aliases, preset.description()].some((text) =>
    text.toLowerCase().includes(needle),
  );
}
