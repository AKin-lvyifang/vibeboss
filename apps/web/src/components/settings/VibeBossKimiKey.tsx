import { readProviderConfigText } from "@t3tools/client-runtime/provider-instance-settings";
import { AuthOrchestrationReadScope, AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { T, useGT } from "gt-react";
import { lazy, Suspense, useState } from "react";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import type { LocalAgentTerminalSession } from "./VibeBossLocalAgentTerminal";
import { localAgentShellExecutable } from "./localAgentSetup";
import { SettingsRow } from "./settingsLayout";

const LocalAgentTerminal = lazy(() =>
  import("./VibeBossLocalAgentTerminal").then(({ VibeBossLocalAgentTerminal }) => ({
    default: VibeBossLocalAgentTerminal,
  })),
);

interface SignInTarget {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
}

const nativeLogin = new Map([
  ["opencode", { agent: "OpenCode", binary: "opencode", args: " auth login" }],
  ["pi", { agent: "Pi", binary: "pi", args: "" }],
  ["muse", { agent: "Muse Code", binary: "muse", args: " login" }],
  ["kiro", { agent: "Kiro", binary: "kiro-cli", args: " login" }],
]);

export function VibeBossNativeLogin({
  driver,
  ...target
}: SignInTarget & { readonly driver: string }) {
  const entry = nativeLogin.get(driver);
  return entry ? <TerminalRow {...target} {...entry} /> : null;
}

export function VibeBossKimiKey(target: SignInTarget) {
  return <TerminalRow {...target} agent="Kimi Code" binary="kimi" args="" kimi />;
}

function TerminalRow({
  environmentId,
  instanceId,
  agent,
  binary,
  args,
  kimi,
}: SignInTarget & {
  readonly agent: string;
  readonly binary: string;
  readonly args: string;
  readonly kimi?: boolean;
}) {
  const gt = useGT();
  const canOperate = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const [terminal, setTerminal] = useState<LocalAgentTerminalSession | null>(null);
  const refresh = useAtomCommand(serverEnvironment.refreshProviders, { reportFailure: false });
  function open() {
    if (!readEnvironmentScope(environmentId, AuthTerminalOperateScope)) return;
    const config = appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId));
    if (!config) return;
    const executable =
      readProviderConfigText(
        config.settings.providerInstances[instanceId]?.config,
        kimi ? "commandPath" : "binaryPath",
      ) ?? binary;
    const command = localAgentShellExecutable(executable, config.environment.platform.os);
    if (!command) return;
    setTerminal({
      agent,
      command: command + args,
      cwd: config.cwd,
      ...(config.environment.platform.os === "windows" ? { shell: "powershell.exe" as const } : {}),
      environmentId,
      keybindings: config.keybindings,
      providerInstanceId: instanceId,
    });
  }
  function recheck() {
    if (readEnvironmentScope(environmentId, AuthOrchestrationReadScope)) {
      void refresh({ environmentId, input: { instanceId, fresh: true, refreshModels: true } });
    }
  }
  if (!canOperate) return null;
  return (
    <SettingsRow
      title={kimi ? gt`Kimi Platform API key` : gt`Account`}
      description={
        kimi
          ? gt`Run kimi, enter /login and choose Kimi Platform API key. API usage is billed separately.`
          : undefined
      }
      control={
        <Button size="sm" variant="outline" disabled={terminal !== null} onClick={open}>
          {kimi ? <T>Set up API key</T> : <T>Sign in</T>}
        </Button>
      }
    >
      {terminal && (
        <Suspense fallback={<T>Preparing command...</T>}>
          <LocalAgentTerminal
            session={terminal}
            expandOnNarrow
            onCommandFinished={recheck}
            onClose={() => {
              setTerminal(null);
              recheck();
            }}
          />
        </Suspense>
      )}
    </SettingsRow>
  );
}
