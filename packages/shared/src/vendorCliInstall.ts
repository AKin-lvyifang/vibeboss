const NATIVE_INSTALL_COMMANDS = {
  claudeAgent: {
    binary: "claude",
    posix: "curl -fsSL https://claude.ai/install.sh | bash",
    windows: "irm https://claude.ai/install.ps1 | iex",
  },
  codex: {
    binary: "codex",
    // CODEX_NON_INTERACTIVE skips the script's "Start Codex now?" prompt.
    posix: "curl -fsSL https://chatgpt.com/codex/install.sh | CODEX_NON_INTERACTIVE=1 sh",
    windows: "$env:CODEX_NON_INTERACTIVE='1'; irm https://chatgpt.com/codex/install.ps1 | iex",
  },
  antigravity: {
    binary: "agy",
    posix: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
    windows: "irm https://antigravity.google/cli/install.ps1 | iex",
  },
} as const;

const ACP_CLI_PRESETS = {
  trae: {
    binary: "~/.local/bin/traecli",
    windowsBinary: "%LOCALAPPDATA%/Programs/TraeCLI/bin/traecli.exe",
    args: ["acp", "serve"],
    posix: 'sh -c "$(curl -fsSL https://trae.cn/trae-cli/install_v2.sh)"',
    windows: "irm https://trae.cn/trae-cli/install_v2.ps1 | iex",
  },
  workbuddy: {
    binary: "codebuddy",
    windowsBinary: "~/AppData/Local/codebuddy/bin/codebuddy.exe",
    args: ["--acp"],
    posix: "npm install -g @tencent-ai/codebuddy-code",
    windows: "irm https://www.codebuddy.cn/cli/install.ps1 | iex",
  },
  deepseek: {
    binary: "dsh",
    windowsBinary: "dsh",
    args: ["--profile", "acp"],
    // A bare npm spec can exclude prereleases even when latest points to one.
    posix: "npm install -g @deepseek-ai/dsh@latest",
    windows: "npm install -g @deepseek-ai/dsh@latest",
  },
} as const;

export type AcpCliPresetId = keyof typeof ACP_CLI_PRESETS;
export const isAcpCliPreset = (id: string): id is AcpCliPresetId =>
  Object.hasOwn(ACP_CLI_PRESETS, id);
export const acpCliPresetIds = Object.keys(ACP_CLI_PRESETS).filter(isAcpCliPreset);

export function acpCliPresetConfig(id: AcpCliPresetId, platform: NodeJS.Platform) {
  const preset = ACP_CLI_PRESETS[id];
  return {
    source: "local" as const,
    commandPath: platform === "win32" ? preset.windowsBinary : preset.binary,
    commandArgs: preset.args,
  };
}

// A matching file name alone must never authorize running an installer.
export function matchAcpCliPreset(config: unknown, platform: NodeJS.Platform) {
  if (platform !== "darwin" && platform !== "win32" && platform !== "linux") return undefined;
  if (
    !config ||
    typeof config !== "object" ||
    !("source" in config) ||
    config.source !== "local" ||
    !("commandPath" in config) ||
    !("commandArgs" in config)
  )
    return undefined;
  const { commandPath, commandArgs } = config;
  if (typeof commandPath !== "string" || !Array.isArray(commandArgs)) return undefined;
  return acpCliPresetIds.find((id) => {
    const expected = acpCliPresetConfig(id, platform);
    return (
      commandPath.trim() === expected.commandPath &&
      commandArgs.length === expected.commandArgs.length &&
      expected.commandArgs.every((arg, index) => arg === commandArgs[index])
    );
  });
}

const VENDOR_CLI_INSTALL_COMMANDS = { ...NATIVE_INSTALL_COMMANDS, ...ACP_CLI_PRESETS };
export type VendorCliInstallDriver = keyof typeof VENDOR_CLI_INSTALL_COMMANDS;

function isNativeDriver(driver: string): driver is keyof typeof NATIVE_INSTALL_COMMANDS {
  return Object.hasOwn(NATIVE_INSTALL_COMMANDS, driver);
}

export function vendorCliInstallCommand(
  driver: VendorCliInstallDriver,
  platform: "darwin" | "linux" | "windows" | "unknown",
): string {
  const commands = VENDOR_CLI_INSTALL_COMMANDS[driver];
  return platform === "windows" ? commands.windows : commands.posix;
}

export function vendorCliBinary(driver: VendorCliInstallDriver): string {
  return VENDOR_CLI_INSTALL_COMMANDS[driver].binary;
}

/**
 * Where each script puts its CLI, given the env the script runs with. None of them changes the
 * PATH of a process that is already running, so the server appends these to the PATH it gives
 * providers.
 */
function vendorCliInstallDirectory(
  driver: keyof typeof NATIVE_INSTALL_COMMANDS,
  input: {
    readonly platform: NodeJS.Platform;
    readonly home: string;
    readonly env: NodeJS.ProcessEnv;
  },
): string {
  const windows = input.platform === "win32";
  const read = (name: string) =>
    (windows
      ? Object.entries(input.env).findLast(([key]) => key.toUpperCase() === name)?.[1]
      : input.env[name]
    )?.trim() || undefined;
  if (!windows) return `${read("HOME") ?? input.home}/.local/bin`;
  const profile = read("USERPROFILE") ?? input.home;
  const localAppData = read("LOCALAPPDATA") ?? `${profile}\\AppData\\Local`;
  switch (driver) {
    case "claudeAgent":
      return `${profile}\\.local\\bin`;
    case "codex":
      return `${localAppData}\\Programs\\OpenAI\\Codex\\bin`;
    case "antigravity":
      return `${localAppData}\\agy\\bin`;
  }
}

export function vendorCliInstallDirectories(input: {
  readonly platform: NodeJS.Platform;
  readonly home: string;
  readonly env: NodeJS.ProcessEnv;
}): ReadonlyArray<string> {
  const drivers = Object.keys(NATIVE_INSTALL_COMMANDS).filter(isNativeDriver);
  return [...new Set(drivers.map((driver) => vendorCliInstallDirectory(driver, input)))];
}
