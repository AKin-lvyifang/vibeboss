import type { EnvironmentId, VibeBossTodayState } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { XIcon } from "lucide-react";
import { useState } from "react";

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
        ? gt("you")
        : props.state.goalsUpdatedBy;
  const at =
    props.state.goalsUpdatedAt === null
      ? ""
      : new Date(props.state.goalsUpdatedAt).toLocaleString(undefined, {
          month: "numeric",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        });

  const submit = async () => {
    setSaving(true);
    const result = await save({
      environmentId: props.environmentId,
      input: { goals: joinGoals(draft) },
    });
    setSaving(false);
    if (result._tag !== "Success") return;
    props.onSaved();
    props.onClose();
  };

  return (
    <aside className="flex w-[420px] shrink-0 flex-col border-l bg-background">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b pr-2 pl-4">
        <h2 className="min-w-0 flex-1 truncate font-medium text-sm">{gt("Goals & principles")}</h2>
        <Button size="icon-sm" variant="ghost" aria-label={gt("Close")} onClick={props.onClose}>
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
        <Button variant="outline" onClick={props.onClose}>
          <T>Cancel</T>
        </Button>
        <Button disabled={!changed || saving} onClick={() => void submit()}>
          <T>Save</T>
        </Button>
      </div>
    </aside>
  );
}
