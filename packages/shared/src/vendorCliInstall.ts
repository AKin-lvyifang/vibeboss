// Download the complete script before starting it. Some regions return a 200 HTML page.
function nativeInstaller(base: string, codex = false) {
  const shell = codex ? "CODEX_NON_INTERACTIVE=1 sh" : "bash";
  return {
    posix: `script=$(curl -fsSL --proto '=https' --connect-timeout 10 --max-time 25 ${base}.sh) || exit 1; case "$script" in '#!'*) printf '%s\\n' "$script" | ${shell} ;; *) exit 1 ;; esac`,
    windows:
      (codex ? "$env:CODEX_NON_INTERACTIVE='1'; " : "") +
      `$scriptText = irm -TimeoutSec 20 -ErrorAction Stop ${base}.ps1; ` +
      "if ($scriptText -is [byte[]]) { $scriptText = [Text.Encoding]::UTF8.GetString($scriptText) }; " +
      "if (!$scriptText -or $scriptText.TrimStart().StartsWith('<')) { exit 1 }; iex $scriptText",
  };
}

const NATIVE_INSTALL_COMMANDS = {
  claudeAgent: { binary: "claude", ...nativeInstaller("https://claude.ai/install") },
  codex: { binary: "codex", ...nativeInstaller("https://chatgpt.com/codex/install", true) },
  antigravity: { binary: "agy", ...nativeInstaller("https://antigravity.google/cli/install") },
} as const;

export const LEGACY_TRAE_WINDOWS_COMMAND = "%LOCALAPPDATA%/Programs/TraeCLI/bin/traecli.exe";

export const npmCliPackages = {
  deepseek: "@deepseek-ai/dsh",
  "qoder-cn": "@qodercn-ai/qoderclicn",
} as const;

export const DEEPSEEK_CHECKING = "Checking DeepSeek Harness.";
export const ANTIGRAVITY_DOWNLOAD_ERROR =
  "Could not download Antigravity. Use a network or proxy that can reach Google, then try again.";
export const NPM_DISK_FULL_ERROR =
  "The file could not be saved on this computer. Check its free disk space.";
export const NPM_REGISTRIES_ERROR =
  "Installation failed with both npm registries. Check the network or proxy, then try again.";

const ACP_CLI_PRESETS = {
  trae: {
    binary: "~/.local/bin/traecli",
    windowsBinary: "%LOCALAPPDATA%/Programs/TraeCLI/bin/traex.exe",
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
    posix: `npm install -g ${npmCliPackages.deepseek}@latest`,
    windows: `npm install -g ${npmCliPackages.deepseek}@latest`,
  },
  "qoder-cn": {
    binary: "qodercn",
    windowsBinary: "qodercn",
    args: ["--acp"],
    posix: `npm install -g ${npmCliPackages["qoder-cn"]}@latest`,
    windows: `npm install -g ${npmCliPackages["qoder-cn"]}@latest`,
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
      (commandPath.trim() === expected.commandPath ||
        (id === "trae" &&
          platform === "win32" &&
          commandPath.trim() === LEGACY_TRAE_WINDOWS_COMMAND)) &&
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

export function vendorPackageDirectory(
  driver: "codex" | "claudeAgent" | "deepseek",
  input: {
    readonly platform: NodeJS.Platform;
    readonly home: string;
    readonly env: NodeJS.ProcessEnv;
  },
) {
  const windows = input.platform === "win32";
  const root = windows
    ? Object.entries(input.env).findLast(([key]) => key.toUpperCase() === "USERPROFILE")?.[1]
    : input.env.HOME;
  return [root || input.home, ".vibeboss", "tools", "vendor", driver].join(windows ? "\\" : "/");
}

export function vendorCliInstallDirectories(input: {
  readonly platform: NodeJS.Platform;
  readonly home: string;
  readonly env: NodeJS.ProcessEnv;
}): ReadonlyArray<string> {
  const drivers = Object.keys(NATIVE_INSTALL_COMMANDS).filter(isNativeDriver);
  const paths = drivers.map((driver) => vendorCliInstallDirectory(driver, input));
  for (const driver of ["codex", "claudeAgent"] as const) {
    paths.push(
      vendorPackageDirectory(driver, input) + (input.platform === "win32" ? "\\bin" : "/bin"),
    );
  }
  return [...new Set(paths)];
}
