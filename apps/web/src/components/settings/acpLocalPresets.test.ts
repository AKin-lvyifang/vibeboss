import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import {
  ACP_LOCAL_PRESETS,
  acpLocalPresetCommand,
  acpLocalPresetForCommand,
  acpLocalPresetForIconKey,
  acpLocalPresetIconKey,
  matchesAcpLocalPreset,
} from "./acpLocalPresets";
import { registryInstanceProfile } from "./VibeBossCnAgents";

describe("acpLocalPresets", () => {
  it("keeps the two Qoder sign-ins separate even when a local command retains a registry id", () => {
    const driver = ProviderDriverKind.make("acpRegistry");
    const existing = { driver, config: { agentId: "qoder", distribution: "auto" } };
    const local = {
      ...existing,
      config: { ...existing.config, source: "local", commandPath: "qodercn" },
    };
    expect(registryInstanceProfile(existing)?.token?.environmentVariable).toBe(
      "QODER_PERSONAL_ACCESS_TOKEN",
    );
    expect(registryInstanceProfile(local)).toBeUndefined();
    expect(
      acpLocalPresetForCommand("C:\\tools\\qodercn.cmd")?.setup?.apiKey?.environmentVariable,
    ).toBe("QODERCN_PERSONAL_ACCESS_TOKEN");
    expect(acpLocalPresetForCommand("qoder")).toBeUndefined();
  });

  it("uses the host's Doubao runtime and keeps its QR account setup", () => {
    const doubao = acpLocalPresetForCommand("doubao")!;
    const windows = acpLocalPresetCommand(doubao, "windows");
    expect(windows).toBe("%LOCALAPPDATA%/doubao_cli/app/current/doubao.exe");
    expect(acpLocalPresetForCommand(windows)).toBe(doubao);
    expect(doubao.setup).toBeUndefined();
    expect(acpLocalPresetCommand(doubao, "darwin")).toBe(
      "~/Library/Application Support/doubao_cli/app/current/doubao",
    );
    const trae = acpLocalPresetForCommand("traecli")!;
    const windowsTrae = acpLocalPresetCommand(trae, "windows");
    expect(windowsTrae).toBe("%LOCALAPPDATA%/Programs/TraeCLI/bin/traex.exe");
    expect(acpLocalPresetForCommand(windowsTrae)).toBe(trae);
    expect(acpLocalPresetForCommand("traecli.exe")).toBe(trae);
  });

  it("recognizes Doubao by executable name, wherever it is installed", () => {
    expect(acpLocalPresetForCommand("/Users/me/.doubao-cli/bin/doubao")?.id).toBe("doubao");
    expect(acpLocalPresetForCommand("doubao")?.id).toBe("doubao");
    expect(acpLocalPresetForCommand("C:\\tools\\doubao.exe")?.id).toBe("doubao");
    expect(acpLocalPresetForCommand("/usr/local/bin/doubao-helper")).toBeUndefined();
    expect(acpLocalPresetForCommand(undefined)).toBeUndefined();
  });

  it("recognizes TRAE and WorkBuddy by their CLI names", () => {
    expect(acpLocalPresetForCommand("/Users/me/.local/bin/traecli")?.id).toBe("trae");
    expect(acpLocalPresetForCommand("/opt/homebrew/bin/codebuddy")?.id).toBe("workbuddy");
  });

  it("recognizes DeepSeek Harness by its npm CLI, including the Windows shim", () => {
    const dsh = acpLocalPresetForCommand("dsh")!;
    expect(dsh.id).toBe("deepseek");
    expect(dsh.commandArgs).toEqual(["--profile", "acp"]);
    expect(acpLocalPresetForCommand("/usr/local/bin/dsh")).toBe(dsh);
    expect(acpLocalPresetForCommand("C:\\Users\\me\\AppData\\Roaming\\npm\\dsh.cmd")).toBe(dsh);
    expect(acpLocalPresetCommand(dsh, "windows")).toBe("dsh");
    expect(dsh.setup?.posixInstall).toBe("npm install -g @deepseek-ai/dsh@latest");
    expect(dsh.setup?.windowsInstall).toBe("npm install -g @deepseek-ai/dsh@latest");
    for (const query of ["dsh", "DeepSeek", "深度求索"]) {
      expect(matchesAcpLocalPreset(dsh, query)).toBe(true);
    }
  });

  it("round-trips the icon key", () => {
    const key = acpLocalPresetIconKey("~/bin/doubao");
    expect(acpLocalPresetForIconKey(key)?.id).toBe("doubao");
    expect(acpLocalPresetForIconKey("claude-acp")).toBeUndefined();
  });

  it("matches search by Chinese or English name", () => {
    const [doubao] = ACP_LOCAL_PRESETS;
    expect(matchesAcpLocalPreset(doubao!, "豆包")).toBe(true);
    expect(matchesAcpLocalPreset(doubao!, "Doubao")).toBe(true);
    expect(matchesAcpLocalPreset(doubao!, "qwen")).toBe(false);
  });
});

it("quotes the managed dsh login on macOS and Windows without falling back to PATH", async () => {
  const { deepSeekLoginCommand } = await import("./localAgentSetup");
  expect(
    deepSeekLoginCommand({ node: "/中文 名/bin/node", script: "/中文 名/bin.js" }, "darwin"),
  ).toBe("'/中文 名/bin/node' '/中文 名/bin.js' web");
  expect(
    deepSeekLoginCommand(
      { node: "C:/User's Home/node.exe", script: "C:/User's Home/bin.js" },
      "windows",
    ),
  ).toBe("& 'C:/User''s Home/node.exe' 'C:/User''s Home/bin.js' web");
  expect(deepSeekLoginCommand({ node: "/bin/node", script: "bad\ninput" }, "darwin")).toBeNull();
});
