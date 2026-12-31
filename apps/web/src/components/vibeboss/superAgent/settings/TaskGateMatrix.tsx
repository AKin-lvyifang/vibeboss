import {
  taskCardGate,
  taskCardGateDiffers,
  taskCardGateStops,
} from "@t3tools/client-runtime/vibeboss-super-agent";
import { taskCardSizeLabel } from "@t3tools/client-runtime/vibeboss-task-card-text";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  TASK_CARD_GATES,
  TASK_CARD_SIZES,
  type TaskCardGate,
  type TaskCardSettings,
  type TaskCardSize,
} from "@t3tools/contracts/vibebossTaskCards";
import { msg, type Msg, T, useGT, useMessages, Var } from "gt-react";
import { LockIcon } from "lucide-react";
import { useState } from "react";

import { TaskSizeLights } from "../../taskCards/parts";
import { SettingLine } from "./parts";
import css from "./taskGates.module.css";

const GATES: Readonly<Record<TaskCardGate, { label: string | Msg; note?: string | Msg }>> = {
  dispatch: {
    label: msg({ context: "a step where a task can stop and ask" })`Before handing out`,
    note: msg`Anything unclear is always asked first`,
  },
  plan: { label: msg({ context: "a step where a task can stop and ask" })`Planning` },
  pick: { label: msg({ context: "a step where a task can stop and ask" })`Picking a design` },
  check: {
    label: msg({ context: "a step where a task can stop and ask" })`Acceptance`,
    note: msg`QA decides, and sends it back when it does not pass`,
  },
  conflict: {
    label: msg({ context: "a step where a task can stop and ask" })`Resolving conflicts`,
    note: msg`Not asked again once you agreed to the merge`,
  },
  merge: { label: msg({ context: "a step where a task can stop and ask" })`Merging` },
  ship: { label: msg({ context: "a step where a task can stop and ask" })`Releasing, going live` },
};

/** Which steps stop and ask, for each size of task. A column reads top to bottom as a task goes. */
export function TaskGateMatrix({
  settings,
  projectId,
  locked,
  onChange,
}: {
  readonly settings: TaskCardSettings;
  /** Null shows what every project starts from. */
  readonly projectId: ProjectId | null;
  readonly locked: string | undefined;
  readonly onChange: (gate: TaskCardGate, size: TaskCardSize, ask: boolean) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  return (
    <div className={css.table}>
      <div className={`${css.row} ${css.head}`}>
        <span />
        {TASK_CARD_SIZES.map((size) => (
          <span key={size}>
            <TaskSizeLights size={size} />
            <span aria-hidden>{taskCardSizeLabel(size, m)}</span>
          </span>
        ))}
      </div>
      {TASK_CARD_GATES.map((gate) => (
        <div key={gate} className={css.row}>
          <div className="self-center py-1.5 text-sm leading-5.25">
            <h3 className="font-medium">{m(GATES[gate].label)}</h3>
            {GATES[gate].note === undefined ? null : (
              <p className="text-muted-foreground text-xs leading-4.5">{m(GATES[gate].note)}</p>
            )}
          </div>
          {TASK_CARD_SIZES.map((size) => {
            const ask = taskCardGate(settings, projectId, gate, size);
            const state = ask
              ? gt({ context: "a step waits for the user's answer" })`Ask me`
              : gt({ context: "a step goes on without asking" })`Auto`;
            return (
              <div key={size} className={css.cell}>
                {ask === null ? null : (
                  <button
                    type="button"
                    className={css.gate}
                    disabled={locked !== undefined}
                    aria-pressed={ask}
                    aria-label={gt`${{ size: taskCardSizeLabel(size, m) }} task, ${{ step: m(GATES[gate].label) }}: ${{ state }}`}
                    data-differs={taskCardGateDiffers(settings, projectId, gate, size) || undefined}
                    onClick={() => onChange(gate, size, !ask)}
                  >
                    {state}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      ))}
      <div className={`${css.row} ${css.foot}`}>
        <h3 className="font-medium text-sm">{gt`Stops at most`}</h3>
        {TASK_CARD_SIZES.map((size) => (
          <span key={size}>
            <Stops count={taskCardGateStops(settings, projectId, size)} />
          </span>
        ))}
      </div>
      <div className={css.locked}>
        <SettingLine
          icon={<LockIcon aria-hidden className="size-4" />}
          title={gt`Deleting, paying, sending things out`}
        >
          <span className="text-muted-foreground text-sm">{gt`Always asks`}</span>
        </SettingLine>
      </div>
    </div>
  );
}

/** A new number drops in; the first one is just there. */
function Stops({ count }: { readonly count: number }) {
  const [shown, setShown] = useState({ count, moved: false });
  if (shown.count !== count) setShown({ count, moved: true });
  const number = (
    <b key={count} className={shown.moved ? css.drop : undefined}>
      {count}
    </b>
  );
  return (
    <T context="how often a task stops to ask">
      <Var>{number}</Var> times
    </T>
  );
}
