import type { AcpRegistrySearchAgent } from "@t3tools/contracts/acpRegistry";
import type { ProviderInstanceConfig } from "@t3tools/contracts/providerInstance";
import { acpCliPresetConfig, vendorCliInstallCommand } from "@t3tools/shared/vendorCliInstall";
import { msg, type M } from "gt-react";
import { m } from "../../i18n/messages";
import type { AcpLocalPreset } from "./acpLocalPresets";
import { KimiCodeIcon, QoderIcon, QwenCodeIcon } from "./VibeBossCnAgentIcons";

const registryAgents = [
  {
    id: "qoder",
    aliases: ["国际版", "国际站", "Qoder 国际版", "Qoder国际版"],
    name: msg("Qoder CLI (International)"),
    description: msg("International edition for qoder.com accounts"),
    Icon: QoderIcon,
    signIn: msg(
      "Authorize your qoder.com account in the browser or enter a personal access token.",
    ),
    token: {
      environmentVariable: "QODER_PERSONAL_ACCESS_TOKEN",
      url: "https://qoder.com/account/integrations",
    },
  },
  {
    id: "qwen-code",
    aliases: ["千问", "通义千问"],
    description: msg("Alibaba’s Qwen coding agent"),
    Icon: QwenCodeIcon,
    // Qwen draws the full provider menu on every change. Short terminals lose the selection.
    expandedTerminal: true,
    signIn: msg("Choose your Qwen subscription or an API key provider in the sign-in terminal."),
  },
  {
    id: "kimi-code",
    aliases: ["月之暗面"],
    description: msg("Moonshot AI’s Kimi coding agent"),
    Icon: KimiCodeIcon,
    interactiveKey: true,
    signIn: msg("Sign in with your Kimi account using the link and code in the terminal."),
  },
];

export function registryAgentProfile(id: string | undefined) {
  return registryAgents.find((agent) => agent.id === id);
}

export function registryInstanceProfile(instance: ProviderInstanceConfig | undefined) {
  const config = instance?.config as Readonly<Record<string, unknown>> | undefined;
  return instance?.driver === "acpRegistry" &&
    config?.source !== "local" &&
    typeof config?.agentId === "string"
    ? registryAgentProfile(config.agentId.trim())
    : undefined;
}

export function registrySearchQuery(query: string): string {
  const needle = query.trim().toLowerCase();
  if (!/\p{Script=Han}/u.test(needle)) return query;
  return (
    registryAgents.find(({ aliases }) =>
      aliases.some((alias) => alias.toLowerCase().includes(needle)),
    )?.id ?? query
  );
}

export function registryInstallMessage(agentId: string, message: string, resolve: M) {
  if (agentId !== "kimi-code") return message;
  const range = /^Kimi Code requires Node\.js (.+?)\. Update Node\.js/u.exec(message)?.[1];
  const minimum = /^>=(\d+\.\d+\.\d+)$/u.exec(range ?? "")?.[1];
  if (minimum)
    return resolve(
      msg`Kimi Code requires Node.js ${{ minimum }} or later. Update Node.js on this computer and try again.`,
    );
  if (range)
    return resolve(
      msg`Kimi Code requires Node.js ${{ range }}. Update Node.js on this computer and try again.`,
    );
  return /\bEBADENGINE\b/u.test(message)
    ? resolve(msg("Update Node.js on this computer and try installing Kimi Code again."))
    : message;
}

export function localizeRegistryAgent(
  agent: AcpRegistrySearchAgent,
  resolve: M,
): AcpRegistrySearchAgent {
  const profile = registryAgentProfile(agent.id);
  return profile
    ? {
        ...agent,
        name: profile.name ? resolve(profile.name) : agent.name,
        description: resolve(profile.description),
      }
    : agent;
}

const cn = acpCliPresetConfig("qoder-cn", "darwin");
export const qoderCnPreset: AcpLocalPreset = {
  id: "qoder-cn",
  name: "Qoder CN",
  aliases: ["国内版", "国内站", "中国版", "Qoder 国内版", "Qoder国内版", "qodercn"],
  description: () => m(msg("China edition for qoder.cn accounts")),
  website: "https://docs.qoder.cn/cli/acp",
  commandPath: cn.commandPath,
  commandArgs: cn.commandArgs,
  Icon: QoderIcon,
  setup: {
    kind: "qoder-cn",
    installUrl: "https://docs.qoder.cn/cli/installation",
    signInUrl: "https://docs.qoder.cn/cli/authentication",
    posixInstall: vendorCliInstallCommand("qoder-cn", "darwin"),
    windowsInstall: vendorCliInstallCommand("qoder-cn", "windows"),
    windowsInstallPath: acpCliPresetConfig("qoder-cn", "win32").commandPath,
    signInArgs: "login",
    apiKey: {
      environmentVariable: "QODERCN_PERSONAL_ACCESS_TOKEN",
      url: "https://qoder.cn/account/integrations",
    },
  },
};
