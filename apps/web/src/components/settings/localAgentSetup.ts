import type { ExecutionEnvironmentPlatformOs } from "@t3tools/contracts/environment";
import type { AcpCliPresetId } from "@t3tools/shared/vendorCliInstall";

export interface LocalAgentSetup {
  readonly kind: AcpCliPresetId;
  readonly installUrl: string;
  readonly signInUrl: string;
  readonly posixInstall: string;
  readonly windowsInstall: string;
  readonly windowsInstallPath: string;
  /** Arguments after the executable that start its sign-in, when running it bare does not. */
  readonly signInArgs?: string;
  /** Offers an API key, saved as this sensitive instance variable, beside the sign-in. */
  readonly apiKey?: { readonly environmentVariable: string; readonly url: string };
}

export function localAgentInstallCommand(
  setup: LocalAgentSetup,
  platform: ExecutionEnvironmentPlatformOs | undefined,
): string | null {
  switch (platform) {
    case "windows":
      return setup.windowsInstall;
    case "darwin":
    case "linux":
      return setup.posixInstall;
    default:
      return null;
  }
}

export function localAgentShellExecutable(
  executable: string,
  platform: ExecutionEnvironmentPlatformOs | undefined,
): string | null {
  // A saved executable is data. Control characters must never reach terminal input.
  if (!executable || /[\p{Cc}\p{Cf}]/u.test(executable)) return null;

  if (platform === "windows") {
    const localPath = /^%LOCALAPPDATA%[\\/](.+)$/iu.exec(executable);
    const homePath = /^~[\\/](.+)$/u.exec(executable);
    const quote = (value: string) => "'" + value.replaceAll("'", "''") + "'";
    if (localPath?.[1]) return `& (Join-Path $env:LOCALAPPDATA ${quote(localPath[1])})`;
    if (homePath?.[1]) return `& (Join-Path $HOME ${quote(homePath[1])})`;
    return /^[\w.-]+$/u.test(executable) ? executable : `& ${quote(executable)}`;
  }

  if (platform === "darwin" || platform === "linux") {
    const path = executable.startsWith("~/") ? executable.slice(2) : executable;
    const escaped = /^[\w./-]+$/u.test(path) ? path : "'" + path.replaceAll("'", "'\\''") + "'";
    return executable.startsWith("~/") ? `~/${escaped}` : escaped;
  }

  return null;
}

export function deepSeekLoginCommand(
  runtime: { node: string; script: string },
  platform: ExecutionEnvironmentPlatformOs | undefined,
) {
  const node = localAgentShellExecutable(runtime.node, platform);
  const script = localAgentShellExecutable(runtime.script, platform);
  if (!node || !script) return null;
  return node + " " + (platform === "windows" ? script.replace(/^& /u, "") : script) + " web";
}
