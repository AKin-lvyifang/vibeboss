import type { EnvironmentId, VibeBossTodayState } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";

import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { Textarea } from "../ui/textarea";
import { joinGoals, splitGoals } from "./todayWeek";
import { VibeBossSubPage } from "./VibeBossShared";

/** Goals and principles: plain prose the Lark agent ranks to-dos by, edited in place. */
export function TodayGoals(props: {
  readonly open: boolean;
  readonly environmentId: EnvironmentId;
  readonly state: VibeBossTodayState;
  readonly onClose: () => void;
  readonly onSaved: () => void;
}) {
  const gt = useGT();
  const save = useAtomCommand(vibeBossEnvironment.saveTodayGoals);
  const sections = splitGoals(props.state.goals);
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

  const commit = async (index: number, body: string) => {
    const current = sections[index];
    if (current === undefined || current.body === body.trim()) return;
    const next = sections.map((section, i) => (i === index ? { ...section, body } : section));
    await save({ environmentId: props.environmentId, input: { goals: joinGoals(next) } });
    props.onSaved();
  };

  return (
    <VibeBossSubPage open={props.open} title={gt("Goals & principles")} onClose={props.onClose}>
      <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-6 px-6 py-6">
          <p className="text-muted-foreground text-sm">
            <T>
              To-dos are ranked by this. Edit it here, or tell any agent in a conversation what
              changed.
            </T>
          </p>
          {sections.map((section, index) => (
            <section
              key={`${section.title}-${props.state.goalsUpdatedAt ?? ""}`}
              className="flex flex-col gap-2"
            >
              <h2 className="font-medium text-sm">{section.title}</h2>
              <Textarea
                defaultValue={section.body}
                aria-label={section.title}
                onBlur={(event) => void commit(index, event.target.value)}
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
    </VibeBossSubPage>
  );
}
