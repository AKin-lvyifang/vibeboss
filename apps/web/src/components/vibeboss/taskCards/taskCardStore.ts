import {
  EMPTY_TASK_IDEA_FILTER,
  type TaskCardLevel,
} from "@t3tools/client-runtime/vibeboss-task-cards";
import { create } from "zustand";

import type { SuperWorkstationTab } from "./SuperWorkstation";
import type { TaskIdeasView } from "./TaskIdeasPage";
import { INITIAL_TASK_LIST_VIEW, type TaskListView } from "./TaskListPage";
import type { TaskStatsView } from "./TaskStatsPage";

export interface TaskCardNotice {
  readonly id: number;
  readonly text: string;
  readonly undo?: (() => void) | undefined;
}

interface TaskCardStore {
  readonly tab: SuperWorkstationTab;
  readonly view: TaskListView;
  readonly ideas: TaskIdeasView;
  readonly stats: TaskStatsView;
  /** Cards opened while they were in the list of tasks: they do not move down under the reader. */
  readonly openedInList: ReadonlyArray<string>;
  readonly rework: { readonly key: string; readonly text: string } | null;
  /** The task whose details are open, by key. */
  readonly details: { readonly key: string; readonly report: boolean } | null;
  readonly notice: TaskCardNotice | null;
  /** Cards and questions waiting for an answer from their computer. */
  readonly busy: ReadonlySet<string>;
  /** Goes to an idea and opens it, whatever the list was showing. */
  readonly showIdea: (key: string) => void;
  readonly setLevel: (key: string, level: TaskCardLevel | undefined) => void;
  readonly setBusy: (key: string, busy: boolean) => void;
  readonly notify: (
    text: string,
    options?: { readonly undo?: (() => void) | undefined; readonly forMs?: number },
  ) => void;
  readonly dismiss: () => void;
}

let noticeId = 0;
let noticeTimer: ReturnType<typeof setTimeout> | undefined;

/** How the user left the Super Workstation. Kept while the app runs, not across restarts. */
export const useTaskCardStore = create<TaskCardStore>((set) => ({
  tab: "tasks",
  view: INITIAL_TASK_LIST_VIEW,
  ideas: { filter: EMPTY_TASK_IDEA_FILTER, sort: "priority", reveal: null },
  stats: { days: 7, by: "roles", allShown: false },
  openedInList: [],
  rework: null,
  details: null,
  notice: null,
  busy: new Set(),
  showIdea: (key) =>
    set(({ view, ideas }) => ({
      tab: "ideas",
      ideas: { ...ideas, filter: EMPTY_TASK_IDEA_FILTER, reveal: key },
      view: { ...view, levels: { ...view.levels, [key]: 2 } },
    })),
  setLevel: (key, level) =>
    set(({ view }) => {
      const { [key]: _previous, ...levels } = view.levels;
      return {
        view: { ...view, levels: level === undefined ? levels : { ...levels, [key]: level } },
      };
    }),
  setBusy: (key, busy) =>
    set((state) => {
      const next = new Set(state.busy);
      if (busy) next.add(key);
      else next.delete(key);
      return { busy: next };
    }),
  notify: (text, { undo, forMs = undo === undefined ? 5_000 : 15_000 } = {}) => {
    clearTimeout(noticeTimer);
    noticeId += 1;
    set({ notice: { id: noticeId, text, undo } });
    noticeTimer = setTimeout(() => set({ notice: null }), forMs);
  },
  dismiss: () => {
    clearTimeout(noticeTimer);
    set({ notice: null });
  },
}));
