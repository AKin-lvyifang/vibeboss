import { deadlineAfter } from "@t3tools/client-runtime/clock";
import { T, useGT, Var } from "gt-react";
import { useState } from "react";

import { isElectron } from "../../env";
import { useDeadlinePassed } from "../../hooks/useDeadline";
import { isWindowsPlatform } from "../../lib/utils";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { RefreshIcon } from "../ui/refresh-icon";
import { SidebarInset } from "../ui/sidebar";
import { Spinner } from "../ui/spinner";
import { WorkspacePageHeader } from "../WorkspacePageHeader";

// The desktop app starts its local server alongside the window; a slow disk can take a few seconds.
const CONNECT_TIMEOUT_MS = 10_000;

/** Home while this computer's VibeBoss server has not answered yet, inside the app shell. */
export function VibeBossHomeConnecting() {
  const gt = useGT();
  const contentArea = workspaceAreaProps("home", 1, gt({ context: "the home screen" })`Home`);
  return (
    <SidebarInset
      {...contentArea}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      {isElectron ? <WorkspacePageHeader electron /> : null}
      <ConnectingState />
    </SidebarInset>
  );
}

/** The same wait, before the app shell mounts (the first-run gate still deciding). */
export function VibeBossAppConnecting() {
  return (
    <main className="flex h-dvh min-h-0 flex-col bg-background text-foreground">
      <ConnectingState />
    </main>
  );
}

/**
 * Until the server answers, nothing proves the workspace is empty, so this says what it waits for
 * and, after a while, how to recover.
 */
function ConnectingState() {
  const [deadline] = useState(() => deadlineAfter(CONNECT_TIMEOUT_MS));
  const failed = useDeadlinePassed(deadline);
  const logsPath = isWindowsPlatform(navigator.platform)
    ? "%USERPROFILE%\\.vibeboss\\userdata\\logs"
    : "~/.vibeboss/userdata/logs";
  return (
    <Empty className="flex-1">
      {failed ? (
        <EmptyHeader className="max-w-md">
          <EmptyTitle>
            <T>Can’t reach VibeBoss on this computer</T>
          </EmptyTitle>
          <EmptyDescription>
            <T>
              The VibeBoss service on this computer isn’t answering. It may still be starting, or it
              may have failed to start.
            </T>
          </EmptyDescription>
          <div className="mt-5 flex justify-center">
            <Button size="sm" onClick={() => window.location.reload()}>
              <RefreshIcon size="md" />
              <T>Retry</T>
            </Button>
          </div>
          <p className="mt-5 text-xs text-muted-foreground [overflow-wrap:anywhere]">
            <T>
              Still stuck? Send the logs in{" "}
              <code className="font-mono">
                <Var>{logsPath}</Var>
              </code>{" "}
              to whoever helps you.
            </T>
          </p>
        </EmptyHeader>
      ) : (
        <EmptyHeader className="max-w-md">
          <Spinner className="mx-auto size-5" />
          <EmptyDescription className="mt-3">
            <T>Connecting to the VibeBoss service on this computer…</T>
          </EmptyDescription>
        </EmptyHeader>
      )}
    </Empty>
  );
}
