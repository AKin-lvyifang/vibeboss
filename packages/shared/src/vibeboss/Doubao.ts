// The installer puts the runtime here even when the CLI is not on PATH.
export const DOUBAO_MAC_COMMAND = "~/Library/Application Support/doubao_cli/app/current/doubao";
export const DOUBAO_WINDOWS_COMMAND = "%LOCALAPPDATA%/doubao_cli/app/current/doubao.exe";

export function isDoubaoAcpCommand(settings: {
  readonly source: string;
  readonly commandPath: string;
  readonly commandArgs: ReadonlyArray<string>;
}) {
  const { source, commandPath, commandArgs } = settings;
  return (
    source === "local" &&
    /(?:^|[\\/])doubao(?:\.exe)?$/iu.test(commandPath.trim()) &&
    commandArgs.length === 2 &&
    commandArgs[0] === "acp" &&
    commandArgs[1] === "serve"
  );
}
