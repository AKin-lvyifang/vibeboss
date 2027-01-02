import {
  type AtomCommandResult,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { openSuperAgent } from "@t3tools/client-runtime/vibeboss-super-agent";
import { SuperAgentError } from "@t3tools/contracts/vibebossSuperAgent";
import * as Schema from "effect/Schema";
import { useEffect, useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { vibeBossEnvironment } from "~/rpc/vibeboss";
import { providersIgnoringCheckedAtAtom } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";

import { type SuperAgentComputer, useSuperAgentFailure } from "../superAgentState";

const isSuperAgentError = Schema.is(SuperAgentError);

/** Why its conversation is not there yet. Without an agent it opens by itself once there is one. */
export type SuperAgentOpenFailure =
  | { readonly kind: "noAgent" }
  | { readonly kind: "failed"; readonly text: string };

/** Makes the thread when this is the first time, and tells the computer it is being looked at. */
export function useOpenSuperAgent(computer: SuperAgentComputer | undefined) {
  const environmentId = computer?.status === "online" ? computer.environmentId : null;
  const opened = computer?.state?.threadId != null;
  const send = useAtomCommand(vibeBossEnvironment.superAgent.open, { reportFailure: false });
  const failureText = useSuperAgentFailure();
  const [failure, setFailure] = useState<SuperAgentOpenFailure | null>(null);
  const open = useStableCallback(send);
  const onResult = useStableCallback((result: AtomCommandResult<unknown, unknown>) => {
    const text = failureText(result);
    if (result._tag === "Success" || text === undefined) return setFailure(null);
    const error = squashAtomCommandFailure(result);
    setFailure(
      isSuperAgentError(error) && error.code === "unavailable"
        ? { kind: "noAgent" }
        : { kind: "failed", text },
    );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opening the page is what creates the Super Agent on its computer, however the page was reached
  useEffect(() => {
    if (environmentId === null) return;
    return openSuperAgent({
      open: () => open({ environmentId, input: {} }),
      subscribe: opened
        ? undefined
        : (retry) =>
            appAtomRegistry.subscribe(providersIgnoringCheckedAtAtom(environmentId), retry),
      onResult,
    });
  }, [environmentId, opened, open, onResult]);
  return {
    failure: opened || environmentId === null ? null : failure,
    retry: () => {
      if (environmentId !== null) void open({ environmentId, input: {} }).then(onResult);
    },
  };
}
