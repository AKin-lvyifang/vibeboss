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
import { SettingsRow } from "./settingsLayout";

const LocalAgentTerminal = lazy(() =>
  import("./VibeBossLocalAgentTerminal").then(({ VibeBossLocalAgentTerminal }) => ({
    default: VibeBossLocalAgentTerminal,
  })),
);

// Kimi's ACP login offers OAuth only. The interactive CLI owns platform keys and model selection.
export function VibeBossKimiKey({
  environmentId,
  instanceId,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
}) {
  const gt = useGT();
  const canOperate = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const [terminal, setTerminal] = useState<LocalAgentTerminalSession | null>(null);
  const refresh = useAtomCommand(serverEnvironment.refreshProviders, { reportFailure: false });
  function open() {
    if (!readEnvironmentScope(environmentId, AuthTerminalOperateScope)) return;
    const config = appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId));
    if (!config) return;
    setTerminal({
      agent: "Kimi Code",
      command: "kimi",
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
      title={gt`Kimi Platform API key`}
      description={gt`Run kimi, enter /login and choose Kimi Platform API key. API usage is billed separately.`}
      control={
        <Button size="sm" variant="outline" disabled={terminal !== null} onClick={open}>
          <T>Set up API key</T>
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
