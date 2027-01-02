import { T, useGT } from "gt-react";
import type { ReactNode } from "react";

import { ListMotion } from "./ListMotion";
import css from "./taskCards.module.css";
import { useTaskCardHost } from "./taskCardHost";
import { TaskIdeasPage, type TaskIdeasPageProps } from "./TaskIdeasPage";
import { TaskListPage, type TaskListPageProps } from "./TaskListPage";

export type SuperWorkstationTab = "tasks" | "ideas" | "stats";

function Tab(props: {
  readonly selected: boolean;
  readonly label: ReactNode;
  readonly count?: number;
  readonly unseen?: string | null;
  readonly onSelect: () => void;
}) {
  const { count, unseen = null } = props;
  return (
    <button type="button" role="tab" aria-selected={props.selected} onClick={props.onSelect}>
      {props.label}
      {count !== undefined && (
        <span key={count} className={css.count}>
          {count > 0 && count}
        </span>
      )}
      {unseen !== null && <i className={css.unread} role="img" aria-label={unseen} />}
      {props.selected && <i className={css.underline} data-motion="thumb:tab" />}
    </button>
  );
}

/** The right panel of the Super Agent: tasks, ideas and statistics. */
export function SuperWorkstationView(
  props: TaskListPageProps & {
    readonly tab: SuperWorkstationTab;
    readonly onTabChange: (tab: SuperWorkstationTab) => void;
    /** An idea arrived since the user last looked. */
    readonly newIdeas: boolean;
    readonly ideas: TaskIdeasPageProps;
    /** Only drawn while its tab is open, as it reads numbers nothing else needs. */
    readonly stats: ReactNode;
  },
) {
  const gt = useGT();
  const { tab, onTabChange, newIdeas, ideas, stats, ...list } = props;
  const { rework } = useTaskCardHost();
  return (
    <ListMotion
      className="flex min-h-0 min-w-0 flex-1 flex-col text-sm text-foreground"
      signal={rework?.key}
    >
      <div className={css.tabs} role="tablist" aria-label={gt`Super Workstation`}>
        <Tab
          selected={tab === "tasks"}
          label={<T>Task list</T>}
          count={list.board.segments.all}
          onSelect={() => onTabChange("tasks")}
        />
        <Tab
          selected={tab === "ideas"}
          label={<T>Ideas</T>}
          count={list.board.ideaCount}
          unseen={newIdeas && tab !== "ideas" ? gt`There are new ideas` : null}
          onSelect={() => onTabChange("ideas")}
        />
        <Tab
          selected={tab === "stats"}
          label={<T>Statistics</T>}
          count={0}
          onSelect={() => onTabChange("stats")}
        />
      </div>
      {tab === "tasks" ? (
        <TaskListPage {...list} />
      ) : tab === "ideas" ? (
        <TaskIdeasPage {...ideas} />
      ) : (
        stats
      )}
    </ListMotion>
  );
}
