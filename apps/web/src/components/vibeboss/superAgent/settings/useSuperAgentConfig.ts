import { useAtomValue } from "@effect/atom-react";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentMachineKind } from "@t3tools/contracts/environment";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  DEFAULT_SUPER_AGENT_AUTO_START,
  type SuperAgentAutoStart,
  type SuperAgentDriver,
  type SuperAgentState,
} from "@t3tools/contracts/vibebossSuperAgent";
import { useGT } from "gt-react";
import { useState } from "react";

import { toastManager } from "~/components/ui/toast";
import { vibeBossEnvironment } from "~/rpc/vibeboss";
import { providersIgnoringCheckedAtAtom } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  type SuperAgentComputer,
  useSuperAgentComputers,
  useSuperAgentFailure,
} from "../superAgentState";

export interface SuperAgentConfigPatch {
  readonly modelSelection?: ModelSelection;
  readonly autoStart?: SuperAgentAutoStart;
}

/** What the settings page, the roles table and the scheduled tasks all show and change. */
export interface SuperAgentConfig {
  readonly computer: { readonly label: string; readonly kind: EnvironmentMachineKind } | null;
  readonly drivers: ReadonlyArray<SuperAgentDriver>;
  readonly providers: ReadonlyArray<ServerProvider>;
  /** Null until the Super Agent was opened once. */
  readonly modelSelection: ModelSelection | null;
  readonly autoStart: SuperAgentAutoStart;
  readonly loading: boolean;
  /** Why nothing can be changed. */
  readonly locked: string | undefined;
  readonly saving: boolean;
  readonly save: (patch: SuperAgentConfigPatch) => Promise<void>;
}

const NOWHERE = EnvironmentId.make("none");

export function useSuperAgentLock() {
  const gt = useGT();
  return (computer: SuperAgentComputer | undefined, allowed: boolean): string | undefined => {
    if (computer === undefined) return gt`No computer is connected.`;
    if (computer.outdated) return gt`Update VibeBoss on ${{ computer: computer.label }} first.`;
    if (computer.status === "offline") return gt`${{ computer: computer.label }} is offline.`;
    if (!allowed) return gt`This connection may not change settings on that computer.`;
    return undefined;
  };
}

export function useSuperAgentConfig(): SuperAgentConfig {
  const gt = useGT();
  const failureText = useSuperAgentFailure();
  const lockOf = useSuperAgentLock();
  const { settingsComputer: computer, host } = useSuperAgentComputers();
  const environmentId = computer?.environmentId ?? NOWHERE;
  const configure = vibeBossEnvironment.superAgent.configure;
  const allowed = useAtomValue(configure.permissionAtom(environmentId));
  const send = useAtomCommand(configure, { reportFailure: false });
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const [draft, setDraft] = useState<SuperAgentConfigPatch | null>(null);
  // The answer shows until the subscription catches up with it.
  const [answer, setAnswer] = useState<SuperAgentState | null>(null);
  const pushed = computer?.state ?? null;
  const saved =
    answer !== null && pushed !== null && answer.revision > pushed.revision ? answer : pushed;

  const save = async (patch: SuperAgentConfigPatch) => {
    setDraft(patch);
    const result: AtomCommandResult<SuperAgentState, unknown> = await send({
      environmentId,
      input: patch,
    });
    setDraft(null);
    if (result._tag === "Success") return setAnswer(result.value);
    const description = failureText(result);
    if (description === undefined) return;
    toastManager.add({
      type: "error",
      title: gt({ context: "a setting" })`Not saved`,
      description,
    });
  };

  return {
    computer: computer ?? (host === null ? null : { label: host.label, kind: "server" as const }),
    drivers: saved?.drivers ?? [],
    providers,
    modelSelection: draft?.modelSelection ?? saved?.modelSelection ?? null,
    autoStart: draft?.autoStart ?? saved?.autoStart ?? DEFAULT_SUPER_AGENT_AUTO_START,
    loading: computer?.status !== "offline" && !computer?.outdated && saved === null,
    locked: lockOf(computer, allowed),
    saving: draft !== null,
    save,
  };
}
