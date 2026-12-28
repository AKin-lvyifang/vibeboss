import { AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";
import { lazy, Suspense, useRef, useState, type ReactNode, type Ref } from "react";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import type { LocalAgentTerminalSession } from "../settings/VibeBossLocalAgentTerminal";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";

const LocalAgentTerminal = lazy(() =>
  import("../settings/VibeBossLocalAgentTerminal").then(({ VibeBossLocalAgentTerminal }) => ({
    default: VibeBossLocalAgentTerminal,
  })),
);

export const INSTALL_COMMAND = "npm install -g bailian-cli";
export const AUTH_LOGIN_COMMAND = "bl auth login --oauth";

export function useBailianSetup(environmentId: EnvironmentId | null, onRefresh: () => void) {
  const gt = useGT();
  const canOperate = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const [terminal, setTerminal] = useState<{
    session: LocalAgentTerminalSession;
    finished: boolean;
  } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  function start(install: boolean) {
    if (
      !environmentId ||
      terminal ||
      !readEnvironmentScope(environmentId, AuthTerminalOperateScope)
    )
      return;
    const config = appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId));
    if (!config) {
      toastManager.add({
        type: "error",
        title: gt`Could not open the setup terminal. Reconnect this device and try again.`,
      });
      return;
    }
    const windows = config.environment.platform.os === "windows";
    // Windows PowerShell 5.1 has no &&. A fresh npm install provides .cmd shims,
    // while an already installed bl can also be a standalone executable.
    const command = !install
      ? AUTH_LOGIN_COMMAND
      : windows
        ? "npm.cmd install -g bailian-cli; if ($?) { bl.cmd auth login --oauth }"
        : `${INSTALL_COMMAND} && ${AUTH_LOGIN_COMMAND}`;
    const session: LocalAgentTerminalSession = {
      agent: gt`Alibaba Cloud Bailian`,
      command,
      ...(windows ? { shell: "powershell.exe" as const } : {}),
      cwd: config.cwd,
      environmentId,
      keybindings: config.keybindings,
    };
    setTerminal({ session, finished: false });
  }

  return {
    canOperate,
    start,
    trigger,
    quotaLoaded() {
      if (terminal?.finished) setTerminal(null);
    },
    terminal: terminal && (
      <div role="cell" className="min-w-0 @2xl/ledger:col-[2/-1]">
        <Suspense fallback={<T>Preparing command...</T>}>
          <LocalAgentTerminal
            session={terminal.session}
            runOnce
            onCommandFinished={() => {
              setTerminal((current) => current && { ...current, finished: true });
              onRefresh();
            }}
            onClose={() => {
              setTerminal(null);
              requestAnimationFrame(() => trigger.current?.focus());
              onRefresh();
            }}
          />
        </Suspense>
      </div>
    ),
  };
}

export function VibeBossBailianSetup({
  triggerRef,
  disabled,
  onStart,
  install,
  children,
}: {
  readonly triggerRef: Ref<HTMLButtonElement>;
  readonly disabled: boolean;
  readonly onStart: (install: boolean) => void;
  readonly install: boolean;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  return (
    <div className="min-w-0 space-y-1 text-xs leading-5 text-muted-foreground">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <strong className="font-medium text-foreground">
          {install ? gt`bl is not installed.` : gt`Not signed in to Bailian.`}
        </strong>
        <Button
          ref={triggerRef}
          size="sm"
          variant="outline"
          onClick={() => onStart(install)}
          disabled={disabled}
        >
          {install ? gt`Install and sign in` : gt`Sign in`}
        </Button>
      </div>
      {install && (
        <p>{gt`If Node.js or npm is missing, install Node.js with npm on this computer, then try again.`}</p>
      )}
      <details>
        <summary className="w-fit cursor-pointer py-1">{gt`Manual setup`}</summary>
        {children}
      </details>
    </div>
  );
}
