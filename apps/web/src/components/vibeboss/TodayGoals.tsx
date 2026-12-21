import type { EnvironmentId, VibeBossTodayState } from "@t3tools/contracts";
import { todayStamp } from "./todayTime";
import { T, useGT, Var } from "gt-react";
import { ArrowLeftIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { joinGoals, splitGoals } from "./todayWeek";

/** Goals and principles: plain prose the Lark agent ranks to-dos by, edited in a side panel. */
export function TodayGoals(props: {
  readonly environmentId: EnvironmentId;
  readonly state: VibeBossTodayState;
  readonly onClose: () => void;
  readonly onSaved: () => void;
  /** Set when opened from another panel: the header gets a back arrow, and save and cancel go back. */
  readonly onBack?: (() => void) | undefined;
}) {
  const gt = useGT();
  const save = useAtomCommand(vibeBossEnvironment.saveTodayGoals);
  const [draft, setDraft] = useState(() => splitGoals(props.state.goals));
  const [saving, setSaving] = useState(false);
  const changed = joinGoals(draft) !== joinGoals(splitGoals(props.state.goals));
  const by =
    props.state.goalsUpdatedBy === null
      ? null
      : props.state.goalsUpdatedBy === "user"
        ? gt`you`
        : props.state.goalsUpdatedBy;
  const at = props.state.goalsUpdatedAt === null ? "" : todayStamp(props.state.goalsUpdatedAt);

  const leave = () => (props.onBack ?? props.onClose)();
  const submit = async () => {
    setSaving(true);
    const result = await save({
      environmentId: props.environmentId,
      input: { goals: joinGoals(draft) },
    });
    setSaving(false);
    if (result._tag !== "Success") return;
    props.onSaved();
    leave();
  };

  return (
    <aside className="flex shrink-0 flex-col bg-background @max-xl/today:absolute @max-xl/today:inset-0 @max-xl/today:z-10 @xl/today:w-[420px] @xl/today:border-l">
      <div
        className={cn(
          "flex h-12 shrink-0 items-center gap-2 border-b pr-2",
          props.onBack ? "pl-2" : "pl-4",
        )}
      >
        {props.onBack ? (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={gt`Back to groups`}
            onClick={props.onBack}
          >
            <ArrowLeftIcon />
          </Button>
        ) : null}
        <h2 className="min-w-0 flex-1 truncate font-medium text-sm">{gt`Goals & principles`}</h2>
        <Button size="icon-sm" variant="ghost" aria-label={gt`Close`} onClick={props.onClose}>
          <XIcon />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <div className="flex flex-col gap-5">
          <p className="text-muted-foreground text-sm">
            <T>
              To-dos are ranked by this. Edit it here, or tell any agent in a conversation what
              changed.
            </T>
          </p>
          {draft.map((section, index) => (
            <section key={section.title} className="flex flex-col gap-2">
              <h3 className="font-medium text-sm">{section.title}</h3>
              <Textarea
                value={section.body}
                aria-label={section.title}
                onChange={(event) => {
                  const body = event.target.value;
                  setDraft(draft.map((item, i) => (i === index ? { ...item, body } : item)));
                }}
              />
            </section>
          ))}
          {by !== null ? (
            <p className="text-muted-foreground text-xs">
              <T>
                Last changed by <Var>{by}</Var> · <Var>{at}</Var>
              </T>
            </p>
          ) : null}
        </div>
      </div>
      <div className="flex shrink-0 justify-end gap-2 border-t px-4 py-3">
        <Button variant="outline" onClick={leave}>
          <T>Cancel</T>
        </Button>
        <Button disabled={!changed || saving} onClick={() => void submit()}>
          <T>Save</T>
        </Button>
      </div>
    </aside>
  );
}
