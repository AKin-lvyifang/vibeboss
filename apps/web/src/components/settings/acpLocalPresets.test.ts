import { describe, expect, it } from "vite-plus/test";

import {
  acpLocalPresetCommand,
  acpLocalPresetForCommand,
  acpLocalPresetForIconKey,
  acpLocalPresetIconKey,
  matchesAcpLocalPreset,
  ACP_LOCAL_PRESETS,
} from "./acpLocalPresets";

describe("acpLocalPresets", () => {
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
    expect(acpLocalPresetCommand(trae, "windows")).toBe(trae.setup?.windowsInstallPath);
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
