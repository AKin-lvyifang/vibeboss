import { useAtomValue } from "@effect/atom-react";
import { patchTaskCardSettings } from "@t3tools/client-runtime/vibeboss-super-agent";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { TaskCardSettings, TaskCardSettingsPatch } from "@t3tools/contracts/vibebossTaskCards";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT } from "gt-react";
import { useRef, useState } from "react";

import { toastManager } from "~/components/ui/toast";
import { vibeBossEnvironment } from "~/rpc/vibeboss";
import { environmentAtomList, environmentIdsKey } from "~/state/environmentAtomList";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  type SuperAgentComputer,
  useSuperAgentComputers,
  useSuperAgentFailure,
} from "../superAgentState";
import { useSuperAgentLock } from "./useSuperAgentConfig";

const { taskSettings, saveTaskSettings } = vibeBossEnvironment.superAgent;
const settingsAtom = environmentAtomList("web-task-card-settings", (environmentId) =>
  taskSettings({ environmentId, input: {} }),
);
const permissionsAtom = environmentAtomList(
  "web-task-card-settings-permissions",
  saveTaskSettings.permissionAtom,
);

/** What one change sends, by computer: a project has its own id on each. */
export type TaskCardSettingsChange = ReadonlyMap<EnvironmentId, TaskCardSettingsPatch>;

/**
 * Tasks live on the computer that does them and read that computer's settings, so a change goes to
 * every connected one. What shows is the host's, or this computer's.
 */
export function useTaskCardSettings() {
  const gt = useGT();
  const failureText = useSuperAgentFailure();
  const lockOf = useSuperAgentLock();
  const send = useAtomCommand(saveTaskSettings, { reportFailure: false });
  const { computers, settingsComputer, here } = useSuperAgentComputers();
  const ready = computers.filter(({ status, outdated }) => status === "online" && !outdated);
  const key = environmentIdsKey(ready.map(({ environmentId }) => environmentId));
  const results = useAtomValue(settingsAtom(key));
  const permissions = useAtomValue(permissionsAtom(key));
  // A save's answer shows until the next read replaces what it was made against.
  const [answers, setAnswers] = useState<
    ReadonlyMap<EnvironmentId, { basis: TaskCardSettings | null; settings: TaskCardSettings }>
  >(new Map());
  const [pending, setPending] = useState<ReadonlyArray<TaskCardSettingsChange>>([]);
  const queue = useRef(Promise.resolve());

  const settingsOf = (environmentId: EnvironmentId): TaskCardSettings | null => {
    const index = ready.findIndex((computer) => computer.environmentId === environmentId);
    const read = index < 0 ? null : AsyncResult.getOrElse(results[index]!, () => null);
    const answer = answers.get(environmentId);
    const saved = answer !== undefined && answer.basis === read ? answer.settings : read;
    return saved === null
      ? null
      : pending.reduce((settings, change) => {
          const patch = change.get(environmentId);
          return patch === undefined ? settings : patchTaskCardSettings(settings, patch);
        }, saved);
  };
  const basisOf = (environmentId: EnvironmentId) => {
    const index = ready.findIndex((computer) => computer.environmentId === environmentId);
    return index < 0 ? null : AsyncResult.getOrElse(results[index]!, () => null);
  };

  const shown: SuperAgentComputer | undefined =
    ready.find((computer) => computer.environmentId === settingsComputer?.environmentId) ??
    ready.find((computer) => computer.environmentId === here) ??
    ready[0];

  const saveOne = async (environmentId: EnvironmentId, patch: TaskCardSettingsPatch) => {
    const result = await send({ environmentId, input: patch });
    if (result._tag === "Success") {
      const settings = result.value;
      setAnswers((before) =>
        new Map(before).set(environmentId, { basis: basisOf(environmentId), settings }),
      );
      return;
    }
    const description = failureText(result);
    if (description === undefined) return;
    const computer = ready.find((item) => item.environmentId === environmentId)?.label ?? "";
    toastManager.add({
      type: "error",
      title:
        ready.length > 1
          ? gt`Not saved on ${{ computer }}`
          : gt({ context: "a setting" })`Not saved`,
      description,
    });
  };
  // One at a time, so quick clicks reach a computer in the order they were made.
  const save = (change: TaskCardSettingsChange) => {
    setPending((before) => [...before, change]);
    queue.current = queue.current.then(async () => {
      await Promise.all([...change].map(([id, patch]) => saveOne(id, patch)));
      setPending((before) => before.filter((item) => item !== change));
    });
  };

  const failed = results.length > 0 && results.every((result) => result._tag === "Failure");
  return {
    computers: ready,
    shown: shown?.environmentId ?? null,
    settingsOf,
    save,
    saving: pending.length > 0,
    loading:
      ready.length > 0 &&
      !failed &&
      shown !== undefined &&
      settingsOf(shown.environmentId) === null,
    locked: lockOf(
      shown ?? computers[0],
      permissions.length > 0 && permissions.every((allowed) => allowed),
    ),
  };
}
