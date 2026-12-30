import * as Schema from "effect/Schema";
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from "react";

import { useLocalStorage } from "./hooks/useLocalStorage";

const SPLIT_KEY = "vibeboss:split-by-project";
const SECTIONS_KEY = "vibeboss:project-sections";
const ASSIGNMENTS_KEY = "vibeboss:thread-sections";
const COLLAPSED_KEY = "vibeboss:collapsed-sections";
const COLUMN_WIDTH_KEY = "vibeboss:split-column-width";
const THREAD_TAB_KEY = "vibeboss:split-thread-tab";
const TIME_RANGE_KEY = "vibeboss:split-time-range";
const LIST_TIME_RANGE_KEY = "vibeboss:list-time-range";
const ALL_PROJECTS_DEFAULT_KEY = "vibeboss:split-all-projects-default-applied";

const CustomSection = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  pinned: Schema.optional(Schema.Boolean),
});
export type CustomSection = typeof CustomSection.Type;

/** Sections the user made inside a project; shown only in the split view. */
const SectionsByProject = Schema.Record(Schema.String, Schema.Array(CustomSection));
/** Thread key → section id. A thread without one stays in Active. */
const SectionByThread = Schema.Record(Schema.String, Schema.String);
const CollapsedSections = Schema.Record(Schema.String, Schema.Boolean);

const NO_SECTIONS: typeof SectionsByProject.Type = {};
const NO_ASSIGNMENTS: typeof SectionByThread.Type = {};
const NO_COLLAPSED: typeof CollapsedSections.Type = {};

export function useSplitByProject() {
  return useLocalStorage(SPLIT_KEY, false, Schema.Boolean);
}

const SplitThreadTab = Schema.Literals(["all", "attention", "unread", "running"]);
const SplitTimeRange = Schema.Literals(["today", "3d", "7d", "all"]);

/** The thread list's tab, in the split view and the single column: All, or one class of thread. */
export function useSplitThreadTab() {
  return useLocalStorage(THREAD_TAB_KEY, "all", SplitThreadTab);
}

/** Keep each layout's previous value and default until the user chooses a range. */
export function useThreadTimeRange(split: boolean) {
  const [splitRange, setSplitRange] = useLocalStorage(TIME_RANGE_KEY, "3d", SplitTimeRange);
  const [listRange, setListRange] = useLocalStorage(LIST_TIME_RANGE_KEY, "all", SplitTimeRange);
  return {
    range: split ? splitRange : listRange,
    setRange: (range: typeof SplitTimeRange.Type) => {
      setSplitRange(range);
      setListRange(range);
    },
  };
}

/**
 * Users who had the split view open on one project before All projects existed land on All
 * projects once; after that their own choice sticks.
 */
export function useAllProjectsDefaultOnce(input: {
  splitByProject: boolean;
  scopeKeys: readonly string[];
  showAllProjects: () => void;
}) {
  const [applied, setApplied] = useLocalStorage(ALL_PROJECTS_DEFAULT_KEY, false, Schema.Boolean);
  const { splitByProject, scopeKeys, showAllProjects } = input;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a one-time move of a stored scope to All projects, recorded in localStorage
  useEffect(() => {
    if (applied) return;
    setApplied(true);
    if (splitByProject && scopeKeys.length > 0) showAllProjects();
  }, [applied, setApplied, splitByProject, scopeKeys, showAllProjects]);
}

export function useProjectSections() {
  return useLocalStorage(SECTIONS_KEY, NO_SECTIONS, SectionsByProject);
}

export function useThreadSections() {
  return useLocalStorage(ASSIGNMENTS_KEY, NO_ASSIGNMENTS, SectionByThread);
}

export function useCollapsedSections() {
  return useLocalStorage(COLLAPSED_KEY, NO_COLLAPSED, CollapsedSections);
}

/** The second column's dragged width; null until the user drags it. */
export function useSplitColumnWidth() {
  return useLocalStorage(COLUMN_WIDTH_KEY, null, SplitColumnWidth);
}
const SplitColumnWidth = Schema.NullOr(Schema.Finite);

// The layout owns the second column; the sidebar renders the project's threads into it.
let splitColumnElement: HTMLElement | null = null;
const splitColumnListeners = new Set<() => void>();

export function setSplitColumnElement(element: HTMLElement | null) {
  if (splitColumnElement === element) return;
  splitColumnElement = element;
  for (const listener of splitColumnListeners) listener();
}

function subscribeSplitColumn(listener: () => void) {
  splitColumnListeners.add(listener);
  return () => {
    splitColumnListeners.delete(listener);
  };
}

export function useSidebarSplitView() {
  const [splitByProject, setSplitByProject] = useSplitByProject();
  const animateOpen = useRef(false);
  const splitColumn = useSyncExternalStore(
    subscribeSplitColumn,
    () => splitColumnElement,
    () => null,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- animate the portal host once it mounts after an explicit split toggle
  useLayoutEffect(() => {
    if (!splitColumn || !animateOpen.current) return;
    animateOpen.current = false;
    splitColumn.animate(
      [
        { opacity: 0.4, transform: "translateX(-8px)" },
        { opacity: 1, transform: "none" },
      ],
      { duration: 140, easing: "ease-out" },
    );
  }, [splitColumn]);

  return {
    splitByProject,
    splitColumn,
    toggleSplit: () => {
      animateOpen.current = !splitByProject;
      setSplitByProject(!splitByProject);
    },
  };
}
