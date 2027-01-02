import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  TASK_CARD_KINDS,
  type TaskCard,
  type TaskCardAsk,
  type TaskCardEvent,
  type TaskCardKind,
  type TaskCardPrAction,
  type TaskCardPriority,
  type TaskCardPullRequest,
  type TaskCardRole,
  type TaskCardSize,
  type TaskCardStep,
  type TaskCardSummary,
  type TaskCardThreadState,
  type TaskCardWaiting,
} from "@t3tools/contracts/vibebossTaskCards";

export interface TaskCardFeed {
  readonly cards: ReadonlyMap<string, TaskCardSummary>;
  readonly threads: ReadonlyMap<string, TaskCardThreadState>;
  readonly settledBefore: string | null;
}

export function reduceTaskCardFeed(feed: TaskCardFeed | null, event: TaskCardEvent): TaskCardFeed {
  if (event.kind === "snapshot") {
    return {
      cards: new Map(event.cards.map((card) => [card.id, card])),
      threads: new Map(event.threads.map((thread) => [thread.threadId, thread])),
      settledBefore: event.settledBefore,
    };
  }
  const base = feed ?? { cards: new Map(), threads: new Map(), settledBefore: null };
  if (event.kind === "thread") {
    return {
      ...base,
      threads: new Map(base.threads).set(event.thread.threadId, event.thread),
    };
  }
  const cards = new Map(base.cards);
  if (event.kind === "removed") {
    for (const id of event.ids) cards.delete(id);
  } else {
    for (const card of event.cards) {
      if ((cards.get(card.id)?.revision ?? 0) <= card.revision) cards.set(card.id, card);
    }
  }
  return { ...base, cards };
}

export interface TaskCardMachine {
  readonly environmentId: EnvironmentId;
  readonly online: boolean;
  /** The last cards it reported. Null until the first answer. */
  readonly feed: TaskCardFeed | null;
}

export interface TaskCardEntry {
  /** Two machines can hold cards with the same title and number, never the same key. */
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly online: boolean;
  readonly card: TaskCardSummary;
}

export const taskCardKey = (environmentId: EnvironmentId, id: string) => `${environmentId}:${id}`;

export function mergeTaskCards(machines: ReadonlyArray<TaskCardMachine>): Array<TaskCardEntry> {
  return machines.flatMap(({ environmentId, online, feed }) =>
    [...(feed?.cards.values() ?? [])].map((card) => ({
      key: taskCardKey(environmentId, card.id),
      environmentId,
      online,
      card,
    })),
  );
}

export type TaskCardState = TaskCardSummary["status"] | NonNullable<TaskCardSummary["activity"]>;

/** The one label a card carries. */
export function taskCardState(card: TaskCardSummary): TaskCardState {
  return card.status === "running" ? (card.activity ?? "running") : card.status;
}

const ANSWERABLE: ReadonlySet<TaskCardSummary["status"]> = new Set(["confirm", "approve", "error"]);
const CONFIRM: ReadonlySet<TaskCardSummary["status"]> = new Set([...ANSWERABLE, "conflict"]);

export const taskCardNeedsUser = (card: TaskCardSummary) =>
  CONFIRM.has(card.status) || card.status === "check";

export const isTaskCardFinished = (card: TaskCardSummary) =>
  card.status === "done" || card.status === "dropped";

/** Somebody began it and it is not over, whether it runs, asks or waits. */
export const isTaskCardUnderWay = (card: TaskCardSummary) =>
  card.startedAt !== null &&
  !isTaskCardFinished(card) &&
  card.status !== "idea" &&
  card.status !== "draft";

/** A guess from the plan: how long a finished card stays where it was before it moves down. */
const FINISHED_STAYS_MS = 10 * 60_000;

/** When a finished card leaves the list, by the clock, so reopening the app gives the same answer. */
export const finishedCardLeavesAt = (card: TaskCardSummary) =>
  (card.finishedAt === null ? 0 : Date.parse(card.finishedAt)) + FINISHED_STAYS_MS;

/** A question from the Super Agent that belongs to no task. */
export interface TaskCardQuestion {
  readonly id: string;
  readonly question: string;
  readonly detail?: string;
  readonly options: TaskCardAsk["options"];
  readonly askedAt: string;
}

export type TaskCardSegment = "all" | "confirm" | "running" | "check";
export const TASK_CARD_SEGMENTS: ReadonlyArray<TaskCardSegment> = [
  "all",
  "confirm",
  "running",
  "check",
];
export type TaskCardSort = "needsUser" | "size" | "recent";
export const TASK_CARD_SORTS: ReadonlyArray<TaskCardSort> = ["needsUser", "size", "recent"];

export interface TaskCardFilter {
  readonly environmentId: EnvironmentId | null;
  readonly kinds: ReadonlyArray<TaskCardKind>;
  /** Titles, because one project has another id on each machine. */
  readonly projects: ReadonlyArray<string>;
}
export const EMPTY_TASK_CARD_FILTER: TaskCardFilter = {
  environmentId: null,
  kinds: [],
  projects: [],
};

export type TaskCardListItem =
  | {
      readonly kind: "card";
      readonly key: string;
      readonly entry: TaskCardEntry;
      readonly number: number | null;
    }
  | {
      readonly kind: "question";
      readonly key: string;
      readonly question: TaskCardQuestion;
      readonly number: number | null;
    };

const SIZE_RANK: Record<TaskCardSize, number> = { large: 2, medium: 1, small: 0 };
type Unnumbered =
  | { kind: "card"; key: string; entry: TaskCardEntry }
  | { kind: "question"; key: string; question: TaskCardQuestion };
const rankOf = (item: Unnumbered) => (item.kind === "card" ? SIZE_RANK[item.entry.card.size] : -1);
const timeOf = (item: Unnumbered) =>
  Date.parse(item.kind === "card" ? item.entry.card.updatedAt : item.question.askedAt);
const byRecent = (a: Unnumbered, b: Unnumbered) =>
  timeOf(b) - timeOf(a) || a.key.localeCompare(b.key);
/** The one order: larger first, then the latest change. Numbers follow it, here and in chat. */
const bySize = (a: Unnumbered, b: Unnumbered) => rankOf(b) - rankOf(a) || byRecent(a, b);

const inSegment = (item: Unnumbered, segment: TaskCardSegment) => {
  if (segment === "all") return true;
  if (item.kind === "question") return segment === "confirm";
  const { status } = item.entry.card;
  return segment === "confirm" ? CONFIRM.has(status) : status === segment;
};

export function taskCardBoard(input: {
  readonly entries: ReadonlyArray<TaskCardEntry>;
  readonly questions: ReadonlyArray<TaskCardQuestion>;
  readonly now: number;
  readonly filter: TaskCardFilter;
  readonly segment: TaskCardSegment;
  readonly sort: TaskCardSort;
  /** Cards that are open or being written on, which stay where they are when they finish. */
  readonly held: ReadonlySet<string>;
}) {
  const { filter, segment, sort } = input;
  const needs: Array<Unnumbered> = input.questions.map((question) => ({
    kind: "question",
    key: `question:${question.id}`,
    question,
  }));
  const running: Array<Unnumbered> = [];
  const waiting: Array<TaskCardEntry> = [];
  const finished: Array<TaskCardEntry> = [];
  let ideaCount = 0;
  for (const entry of input.entries) {
    const { card } = entry;
    const item: Unnumbered = { kind: "card", key: entry.key, entry };
    if (card.status === "idea") ideaCount += 1;
    else if (taskCardNeedsUser(card)) needs.push(item);
    else if (card.status === "running") running.push(item);
    else if (card.status === "waiting") waiting.push(entry);
    else if (isTaskCardFinished(card) && card.settledAt === null) {
      if (input.held.has(entry.key) || finishedCardLeavesAt(card) > input.now) running.push(item);
      else finished.push(entry);
    }
  }
  needs.sort(bySize);
  running.sort(bySize);
  waiting.sort(
    (a, b) =>
      Date.parse(a.card.updatedAt) - Date.parse(b.card.updatedAt) || a.key.localeCompare(b.key),
  );
  finished.sort(
    (a, b) =>
      finishedCardLeavesAt(b.card) - finishedCardLeavesAt(a.card) || a.key.localeCompare(b.key),
  );

  const matches = (card: TaskCardSummary) =>
    (filter.kinds.length === 0 || filter.kinds.includes(card.kind)) &&
    (filter.projects.length === 0 || filter.projects.includes(card.projectTitle));
  const inFilter = (entry: TaskCardEntry) =>
    (filter.environmentId === null || entry.environmentId === filter.environmentId) &&
    matches(entry.card);
  const shows = (item: Unnumbered) => item.kind === "question" || inFilter(item.entry);

  const answerable = needs.filter(
    (item) => item.kind === "question" || ANSWERABLE.has(item.entry.card.status),
  );
  const numbers = new Map(
    answerable.length > 1 ? answerable.map((item, index) => [item.key, index + 1]) : [],
  );

  const all = [...needs, ...running];
  const listed = all.filter(shows);
  if (sort !== "needsUser") listed.sort(sort === "size" ? bySize : byRecent);
  const needKeys = new Set(needs.map((item) => item.key));
  const items = listed
    .filter((item) => inSegment(item, segment))
    .map((item): TaskCardListItem => ({ ...item, number: numbers.get(item.key) ?? null }));
  const filtered =
    filter.environmentId !== null || filter.kinds.length > 0 || filter.projects.length > 0;
  const everyCard = [
    ...all.flatMap((item) => (item.kind === "card" ? [item.entry] : [])),
    ...waiting,
    ...finished,
  ];
  /** Tasks at work or asking on each machine, as the filter would show them. */
  const environmentCounts = new Map<EnvironmentId, number>();
  for (const item of all) {
    if (item.kind === "question" || !matches(item.entry.card)) continue;
    const { environmentId } = item.entry;
    environmentCounts.set(environmentId, (environmentCounts.get(environmentId) ?? 0) + 1);
  }
  const projects = new Map<string, TaskCardEntry>();
  for (const entry of everyCard) {
    if (!projects.has(entry.card.projectTitle)) projects.set(entry.card.projectTitle, entry);
  }
  const count = (key: TaskCardSegment) => listed.filter((item) => inSegment(item, key)).length;

  return {
    items,
    /** The card that opens by itself. */
    firstKey: items.find((item) => needKeys.has(item.key))?.key ?? null,
    segments: {
      all: listed.length,
      confirm: count("confirm"),
      running: count("running"),
      check: count("check"),
    } satisfies Record<TaskCardSegment, number>,
    waiting: segment === "all" ? waiting.filter(inFilter) : [],
    finished: segment === "all" ? finished.filter(inFilter) : [],
    finishedTotal: finished.length,
    /** Everything that needs the user, whatever the filter says. */
    pendingCount: needs.length,
    /** Cards that need the user, or belong to the chosen segment, outside the filter. */
    hiddenCount: filtered
      ? all.filter(
          (item) =>
            !shows(item) && (segment === "all" ? needKeys.has(item.key) : inSegment(item, segment)),
        ).length
      : 0,
    filtered,
    ideaCount,
    environmentCounts,
    kinds: TASK_CARD_KINDS.filter((kind) => everyCard.some((entry) => entry.card.kind === kind)),
    projects: [...projects].map(([title, entry]) => ({ title, entry })),
  };
}
export type TaskCardBoard = ReturnType<typeof taskCardBoard>;

/** Tasks somebody works on or waits for the user with. */
export const openTaskCount = (entries: ReadonlyArray<TaskCardEntry>) =>
  entries.filter(({ card }) => card.status === "running" || taskCardNeedsUser(card)).length;

export const TASK_CARD_PRIORITIES: ReadonlyArray<TaskCardPriority> = ["high", "medium", "low"];
export type TaskIdeaSort = "priority" | "recent" | "size";
export const TASK_IDEA_SORTS: ReadonlyArray<TaskIdeaSort> = ["priority", "recent", "size"];
export interface TaskIdeaFilter {
  readonly priority: TaskCardPriority | null;
  /** By title, because one project has another id on each machine. Empty is "no project". */
  readonly project: string | null;
}
export const EMPTY_TASK_IDEA_FILTER: TaskIdeaFilter = { priority: null, project: null };

export const taskIdeaPriority = (card: TaskCardSummary): TaskCardPriority =>
  card.idea?.priority ?? "medium";
export const taskIdeaMentionedAt = (card: TaskCardSummary) =>
  card.idea?.mentionedAt ?? card.createdAt;
/** It was sent out once and came back before anything was done. */
export const taskIdeaTakenBack = ({ status, startedAt }: TaskCardSummary) =>
  status === "idea" && startedAt !== null;
const ideaProject = ({ projectId, projectTitle }: TaskCardSummary) =>
  projectId === null ? "" : projectTitle;

export function taskIdeaBoard(input: {
  readonly entries: ReadonlyArray<TaskCardEntry>;
  readonly filter: TaskIdeaFilter;
  readonly sort: TaskIdeaSort;
}) {
  const { filter, sort } = input;
  const byMention = (a: TaskCardEntry, b: TaskCardEntry) =>
    Date.parse(taskIdeaMentionedAt(b.card)) - Date.parse(taskIdeaMentionedAt(a.card)) ||
    a.key.localeCompare(b.key);
  const rank = ({ card }: TaskCardEntry) =>
    sort === "size"
      ? SIZE_RANK[card.size]
      : sort === "priority"
        ? TASK_CARD_PRIORITIES.indexOf(taskIdeaPriority(card))
        : 0;
  const all = input.entries.filter(({ card }) => card.status === "idea").sort(byMention);
  const inProject = all.filter(
    ({ card }) => filter.project === null || ideaProject(card) === filter.project,
  );
  const projects = Map.groupBy(all, ({ card }) => ideaProject(card));
  return {
    items: inProject
      .filter(({ card }) => filter.priority === null || taskIdeaPriority(card) === filter.priority)
      .sort((a, b) => rank(a) - rank(b) || byMention(a, b)),
    total: all.length,
    counts: {
      all: inProject.length,
      high: inProject.filter(({ card }) => taskIdeaPriority(card) === "high").length,
      medium: inProject.filter(({ card }) => taskIdeaPriority(card) === "medium").length,
      low: inProject.filter(({ card }) => taskIdeaPriority(card) === "low").length,
    } satisfies Record<TaskCardPriority | "all", number>,
    /** In the order of the list. An empty title is "no project". */
    projects: [...projects].map(([title, entries]) => ({
      title,
      entry: entries[0]!,
      count: entries.length,
    })),
    /** The one that waits the longest. */
    oldest: all.at(-1) ?? null,
  };
}
export type TaskIdeaBoard = ReturnType<typeof taskIdeaBoard>;

/** 0 closed, 1 the question, 2 also the pull request, the work tree and the footer. */
export type TaskCardLevel = 0 | 1 | 2;

export function taskCardLevel(input: {
  readonly stored: TaskCardLevel | undefined;
  readonly prompted: boolean;
  readonly first: boolean;
  readonly reworking: boolean;
}): TaskCardLevel {
  const level = input.stored ?? (input.first ? 1 : 0);
  if (input.reworking) return level === 2 ? 2 : 1;
  // A card with nothing to ask has no first level.
  return input.prompted || level === 2 ? level : 0;
}

export const nextTaskCardLevel = (level: TaskCardLevel, prompted: boolean): TaskCardLevel =>
  prompted ? (((level + 1) % 3) as TaskCardLevel) : level === 0 ? 2 : 0;

export type TaskCardViewTarget = "pullRequest" | "report" | "plan" | "demo" | "details";
export type TaskCardPromptAction =
  | { readonly kind: "option"; readonly optionId: string }
  | { readonly kind: "pullRequest"; readonly action: TaskCardPrAction }
  | { readonly kind: "rework" }
  | { readonly kind: "view"; readonly target: TaskCardViewTarget };
export interface TaskCardPromptButton {
  /** One of TASK_CARD_ANSWERS, "viewReport", or an agent's own option. */
  readonly id: string;
  readonly tone: "view" | "secondary" | "primary";
  /** Null when the client words it from `id`. */
  readonly label: string | null;
  readonly action: TaskCardPromptAction;
}
export interface TaskCardPrompt {
  readonly gate: TaskCardAsk["gate"];
  readonly ask: TaskCardAsk | null;
  readonly buttons: ReadonlyArray<TaskCardPromptButton>;
}

const VIEW_BY_ID: Readonly<Record<string, TaskCardViewTarget>> = {
  viewPr: "pullRequest",
  viewResult: "demo",
  viewDrafts: "demo",
};
const VIEW_BY_GATE: Partial<Record<TaskCardAsk["gate"], TaskCardViewTarget>> = {
  plan: "plan",
  pick: "demo",
  ship: "demo",
  check: "report",
};
const TONE_ORDER = { view: 0, secondary: 1, primary: 2 } as const;
type AskOption = TaskCardAsk["options"][number];
const DEFAULT_OPTIONS: Partial<Record<TaskCardAsk["gate"], ReadonlyArray<AskOption>>> = {
  conflict: [
    { id: "viewPr", role: "view" },
    { id: "resolve", role: "primary" },
  ],
  merge: [
    { id: "hold", role: "secondary" },
    { id: "merge", role: "primary" },
  ],
  check: [
    { id: "rework", role: "secondary" },
    { id: "accept", role: "primary" },
  ],
};

/** Buttons for a set of answers: at most one primary, on the right, and none when picking. */
export function taskCardOptionButtons(
  options: ReadonlyArray<AskOption>,
  { gate, recommended }: Partial<Pick<TaskCardAsk, "gate" | "recommended">> = {},
): Array<TaskCardPromptButton> {
  const primaryId =
    gate === "pick"
      ? undefined
      : (
          options.find((option) => option.id === recommended) ??
          options.find((option) => option.role === "primary")
        )?.id;
  const buttons = options.map(({ id, label, role }): TaskCardPromptButton => ({
    id,
    label: label ?? null,
    tone: role === "view" ? "view" : id === primaryId ? "primary" : "secondary",
    action:
      role === "view"
        ? {
            kind: "view",
            target:
              VIEW_BY_ID[id] ?? (gate === undefined ? undefined : VIEW_BY_GATE[gate]) ?? "details",
          }
        : id === "rework"
          ? { kind: "rework" }
          : { kind: "option", optionId: id },
  }));
  return buttons.sort((a, b) => TONE_ORDER[a.tone] - TONE_ORDER[b.tone]);
}

/** The plan a card asks about, from its lead's folder. */
export const taskPlanFile = ({ ask }: TaskCardSummary): string | null =>
  ask?.gate === "plan" ? (ask.file ?? null) : null;

/** Only a version ID adopts a Demo. A lead's free-form options have no link to the drafts. */
function askOptions(ask: TaskCardAsk): ReadonlyArray<AskOption> {
  const versions = ask.gate === "pick" ? (ask.demoVersions ?? []) : [];
  if (versions.length > 0) {
    const views = ask.options.filter(({ role }) => role === "view");
    return [
      ...(views.length > 0 ? views : [{ id: "viewDrafts", role: "view" } as const]),
      ...versions.map(({ versionId }) => ({ id: versionId, role: "secondary" }) as const),
    ];
  }
  return ask.options.length > 0 ? ask.options : (DEFAULT_OPTIONS[ask.gate] ?? []);
}

/** What the card asks the user, the same wherever it is drawn. Null when it asks nothing. */
export function taskCardPrompt(card: TaskCardSummary): TaskCardPrompt | null {
  const { ask } = card;
  if (!taskCardNeedsUser(card)) return null;
  if (ask === null) {
    // A conflict shows as soon as the pull request reports it, before anyone asked about it.
    if (card.status !== "conflict") return null;
    return {
      gate: "conflict",
      ask,
      buttons: taskCardOptionButtons(DEFAULT_OPTIONS.conflict ?? []).map((button) =>
        button.id === "resolve"
          ? { ...button, action: { kind: "pullRequest", action: "resolve" } }
          : button,
      ),
    };
  }
  const options = askOptions(ask);
  const buttons = taskCardOptionButtons(options, ask).filter(
    ({ action }) => action.kind !== "view" || action.target !== "report" || card.hasReport,
  );
  return {
    gate: ask.gate,
    ask,
    buttons:
      ask.gate === "check" && card.hasReport && !buttons.some((button) => button.tone === "view")
        ? [
            {
              id: "viewReport",
              label: null,
              tone: "view",
              action: { kind: "view", target: "report" },
            },
            ...buttons,
          ]
        : buttons,
  };
}

/** One action at a time: conflicts, then failed checks, then readiness, then merging. */
export function taskCardPullRequestAction(
  card: TaskCardSummary,
  pullRequest: TaskCardPullRequest,
): Exclude<TaskCardPrAction, "hold"> | null {
  switch (pullRequest.state) {
    case "conflict":
      return "resolve";
    case "checksFailed":
      return "fix";
    case "draft":
      return "ready";
    case "open":
      return card.status === "done" ||
        card.status === "confirm" ||
        card.status === "approve" ||
        isHeldMerge(card)
        ? "merge"
        : null;
    default:
      return null;
  }
}

/** The user put off going live, not a merge. */
export const isHeldShip = (waiting: TaskCardWaiting | null): boolean =>
  waiting?.reason === "hold" && waiting.gate === "ship";
const isHeldMerge = (card: TaskCardSummary) =>
  card.status === "waiting" &&
  card.waiting?.reason === "hold" &&
  !isHeldShip(card.waiting) &&
  card.pullRequest?.state === "open";

export type TaskCardWaitingAction = "start" | "resume" | "askNow" | "merge" | "ship";
/** How a waiting card goes on. */
export function taskCardWaitingAction(card: TaskCardSummary): TaskCardWaitingAction {
  if (isHeldMerge(card)) return "merge";
  if (isHeldShip(card.waiting)) return "ship";
  if (card.waiting?.reason === "paused" || card.waiting?.reason === "hold") return "resume";
  return card.waiting?.reason === "time" ? "askNow" : "start";
}

export type TaskCardPip = TaskCardSummary["stepMarks"][number];
/** One per step. A finished card shows none. */
export const taskCardPips = (card: TaskCardSummary): ReadonlyArray<TaskCardPip> =>
  isTaskCardFinished(card) ? [] : card.stepMarks;

export type TaskCardStepMark = "none" | "now" | "waiting" | "done" | "failed" | "cut";
export interface TaskCardStepRow {
  readonly step: Omit<TaskCardStep, "children">;
  /** Empty for a dropped step, which no longer counts. */
  readonly number: string;
  readonly mark: TaskCardStepMark;
}
export interface TaskCardStepGroup extends TaskCardStepRow {
  /** Empty for a step that is not a phase. */
  readonly children: ReadonlyArray<TaskCardStepRow>;
  readonly done: number;
  readonly total: number;
}

/** The step the work is on: the one under way, else the first that is left. */
function currentStepId(card: TaskCard): string | null {
  const leaves = card.steps.flatMap((step) => step.children ?? [step]);
  const current =
    leaves.find((step) => step.state === "doing" || step.state === "failed") ??
    leaves.find((step) => step.state === "todo");
  return current?.id ?? null;
}

export function taskCardStepRows(card: TaskCard): Array<TaskCardStepGroup> {
  const currentId = currentStepId(card);
  const currentMark: TaskCardStepMark =
    card.status === "error"
      ? "failed"
      : taskCardNeedsUser(card)
        ? "waiting"
        : card.status === "running"
          ? "now"
          : "none";
  const mark = (step: Pick<TaskCardStep, "id" | "state">): TaskCardStepMark =>
    step.state === "done" || step.state === "cut" || step.state === "failed"
      ? step.state
      : step.id === currentId
        ? currentMark
        : "none";
  const numbered = <S extends { readonly state: TaskCardStep["state"] }>(
    steps: ReadonlyArray<S>,
  ) => {
    let number = 0;
    return steps.map((step) => [step, step.state === "cut" ? null : (number += 1)] as const);
  };
  return numbered(card.steps).map(([step, number]) => {
    const children = numbered(step.children ?? []).map(([child, childNumber]) => ({
      step: child,
      number: childNumber === null ? "" : `${number ?? ""}.${childNumber}`,
      mark: mark(child),
    }));
    const counted = children.filter((child) => child.mark !== "cut");
    const done = counted.filter((child) => child.mark === "done").length;
    return {
      step,
      number: number === null ? "" : `${number}`,
      mark:
        children.length === 0 || step.state === "cut"
          ? mark(step)
          : done === counted.length
            ? "done"
            : (children.find((child) => child.step.id === currentId)?.mark ?? "none"),
      children,
      done,
      total: counted.length,
    };
  });
}

/** The rows a fixed-height card has room for, around the step the work is on. */
export function taskCardStepWindow<R extends TaskCardStepRow>(
  rows: ReadonlyArray<R>,
  size = 3,
): ReadonlyArray<R> {
  const counted = rows.filter((row) => row.mark !== "cut");
  const current = counted.findIndex((row) => row.mark !== "done");
  const start = current === -1 ? counted.length - size : current - 1;
  const from = Math.max(0, Math.min(start, counted.length - size));
  return counted.slice(from, from + size);
}

export interface TaskCardTreeLeaf extends TaskCardStepRow {
  readonly roles: ReadonlyArray<TaskCardRole>;
  /** Finished steps start closed; opening one shows who did it. */
  readonly startsOpen: boolean;
}
export interface TaskCardTreeNode extends TaskCardTreeLeaf {
  readonly children: ReadonlyArray<TaskCardTreeLeaf>;
  readonly done: number;
  readonly total: number;
}

/** Lead, then steps, then the members who worked on each one. */
export function taskCardTree(card: TaskCard): {
  readonly steps: ReadonlyArray<TaskCardTreeNode>;
  readonly looseRoles: ReadonlyArray<TaskCardRole>;
} {
  const groups = taskCardStepRows(card);
  const leaves = groups.flatMap((group) => (group.children.length > 0 ? group.children : [group]));
  const currentId = currentStepId(card);
  const stepOf = (role: TaskCardRole) => {
    const leaf = leaves.find((row) => row.step.id === role.stepId);
    if (leaf === undefined) return null;
    // A member still running under a finished step works on what the card is on now.
    return role.state === "running" && leaf.mark === "done" && currentId !== null
      ? currentId
      : leaf.step.id;
  };
  const leaf = (row: TaskCardStepRow): TaskCardTreeLeaf => ({
    ...row,
    roles: card.roles.filter((role) => stepOf(role) === row.step.id),
    startsOpen: row.mark !== "done",
  });
  return {
    steps: groups.map((group) => ({
      ...group,
      ...leaf(group),
      startsOpen:
        group.children.length === 0
          ? group.mark !== "done"
          : !isTaskCardFinished(card) &&
            group.children.some((child) => child.step.id === currentId),
      children: group.children.map(leaf),
    })),
    looseRoles: card.roles.filter((role) => stepOf(role) === null),
  };
}
