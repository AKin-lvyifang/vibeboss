import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  TaskCard,
  TaskCardAsk,
  TaskCardPullRequest,
  TaskCardStep,
  TaskCardSummary,
} from "@t3tools/contracts/vibebossTaskCards";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  EMPTY_TASK_CARD_FILTER,
  finishedCardLeavesAt,
  mergeTaskCards,
  nextTaskCardLevel,
  reduceTaskCardFeed,
  taskCardBoard,
  taskCardLevel,
  taskCardPips,
  taskCardPrompt,
  taskCardPullRequestAction,
  taskCardState,
  taskCardStepRows,
  taskCardTree,
  taskCardWaitingAction,
  taskIdeaBoard,
  type TaskCardFeed,
  type TaskCardQuestion,
} from "./vibebossTaskCards.ts";

const home = EnvironmentId.make("home");
const work = EnvironmentId.make("work");
const now = Date.parse("2027-01-01T12:00:00.000Z");
const at = (minutesAgo: number) =>
  DateTime.formatIso(DateTime.makeUnsafe(now - minutesAgo * 60_000));

const summary = (id: string, over: Partial<TaskCardSummary> = {}): TaskCardSummary => ({
  id,
  number: 1,
  revision: 1,
  projectId: null,
  projectTitle: "VibeBoss",
  title: id,
  kind: "bug",
  size: "medium",
  status: "running",
  statusLine: null,
  working: [],
  stepMarks: [],
  reworkCount: 0,
  ask: null,
  waiting: null,
  planVersion: 1,
  provisional: false,
  asksAt: [],
  stepsDone: 0,
  stepsTotal: 0,
  pullRequest: null,
  pullRequestCount: 0,
  leadThreadId: null,
  followed: false,
  origin: "superAgent",
  idea: null,
  unread: false,
  settledAt: null,
  startedAt: null,
  finishedAt: null,
  createdAt: at(1000),
  updatedAt: at(60),
  ...over,
});
const ask = (over: Partial<TaskCardAsk> = {}): TaskCardAsk => ({
  id: "ask",
  gate: "question",
  question: "?",
  options: [],
  askedAt: at(5),
  ...over,
});
const confirm = (id: string, over: Partial<TaskCardSummary> = {}) =>
  summary(id, { status: "confirm", ask: ask({ id: `ask-${id}` }), ...over });
const pullRequest = (over: Partial<TaskCardPullRequest> = {}): TaskCardPullRequest => ({
  host: "github.com",
  repository: "a/b",
  number: 318,
  title: "Fix",
  url: "https://github.com/a/b/pull/318",
  baseBranch: "main",
  headBranch: "fix",
  state: "open",
  headSha: "abc",
  changedFiles: 1,
  additions: 5,
  deletions: 1,
  checks: null,
  ...over,
});
const step = (id: string, over: Partial<TaskCardStep> = {}): TaskCardStep => ({
  id,
  title: id,
  state: "todo",
  ask: false,
  ...over,
});
const detail = (over: Partial<TaskCard>): TaskCard => ({
  ...summary("card"),
  description: "",
  steps: [],
  gates: [],
  changes: [],
  qa: null,
  report: null,
  picks: [],
  grants: [],
  roles: [],
  lead: null,
  pullRequests: [],
  ...over,
});
const feed = (...cards: ReadonlyArray<TaskCardSummary>): TaskCardFeed =>
  reduceTaskCardFeed(null, { kind: "snapshot", cards, threads: [], settledBefore: null });
const board = (
  cards: ReadonlyArray<TaskCardSummary>,
  over: Partial<Parameters<typeof taskCardBoard>[0]> = {},
) =>
  taskCardBoard({
    entries: mergeTaskCards([{ environmentId: home, online: true, feed: feed(...cards) }]),
    questions: [],
    now,
    filter: EMPTY_TASK_CARD_FILTER,
    segment: "all",
    sort: "needsUser",
    held: new Set(),
    ...over,
  });
const ids = (result: ReturnType<typeof taskCardBoard>) =>
  result.items.map((item) => (item.kind === "card" ? item.entry.card.id : item.question.id));

describe("feed", () => {
  it("applies changes and removals, ignores an older revision, and starts over on a snapshot", () => {
    let state = feed(summary("a", { revision: 3, title: "new" }), summary("b"));
    state = reduceTaskCardFeed(state, {
      kind: "changed",
      cards: [summary("a", { revision: 2, title: "old" }), summary("c")],
    });
    expect(state.cards.get("a")?.title).toBe("new");
    expect([...state.cards.keys()]).toEqual(["a", "b", "c"]);
    state = reduceTaskCardFeed(state, { kind: "removed", ids: ["b"] });
    expect(state.cards.has("b")).toBe(false);
    state = reduceTaskCardFeed(state, {
      kind: "snapshot",
      cards: [summary("d")],
      threads: [],
      settledBefore: null,
    });
    expect([...state.cards.keys()]).toEqual(["d"]);
  });
});

describe("two machines", () => {
  const entries = mergeTaskCards([
    { environmentId: home, online: true, feed: feed(summary("x", { title: "Same" })) },
    { environmentId: work, online: false, feed: feed(summary("x", { title: "Same" })) },
    { environmentId: EnvironmentId.make("new"), online: true, feed: null },
  ]);

  it("keeps cards that share a title, number and id apart", () => {
    expect(entries).toHaveLength(2);
    expect(new Set(entries.map((entry) => entry.key)).size).toBe(2);
  });

  it("keeps showing what an offline machine last reported", () => {
    expect(entries.map((entry) => entry.online)).toEqual([true, false]);
    const result = board([], { entries });
    expect(result.items).toHaveLength(2);
    expect(result.environmentCounts).toEqual(
      new Map([
        [home, 1],
        [work, 1],
      ]),
    );
  });

  it("narrows to one machine", () => {
    const result = board([], {
      entries,
      filter: { ...EMPTY_TASK_CARD_FILTER, environmentId: work },
    });
    expect(result.items).toHaveLength(1);
    expect(result.environmentCounts.get(home)).toBe(1);
  });
});

describe("board order", () => {
  it("lists what needs the user first, larger first, then the latest change", () => {
    const cards = [
      summary("run-large", { size: "large" }),
      confirm("small", { size: "small" }),
      confirm("large-old", { size: "large", updatedAt: at(90) }),
      confirm("large-new", { size: "large", updatedAt: at(10) }),
      summary("run-small", { size: "small", updatedAt: at(1) }),
    ];
    expect(ids(board(cards))).toEqual([
      "large-new",
      "large-old",
      "small",
      "run-large",
      "run-small",
    ]);
    expect(ids(board(cards, { sort: "size" }))).toEqual([
      "large-new",
      "run-large",
      "large-old",
      "run-small",
      "small",
    ]);
    expect(ids(board(cards, { sort: "recent" }))[0]).toBe("run-small");
  });

  it("numbers open questions only when there are several, and keeps the numbers under a filter", () => {
    const question: TaskCardQuestion = {
      id: "role",
      question: "Add a role?",
      options: [],
      askedAt: at(1),
    };
    const numbers = (result: ReturnType<typeof taskCardBoard>) =>
      result.items.map((item) => item.number);
    expect(numbers(board([confirm("a")]))).toEqual([null]);
    const cards = [
      confirm("a", { size: "large" }),
      summary("conflict", { status: "conflict", size: "large", updatedAt: at(90) }),
      confirm("b", { size: "small", projectTitle: "Other" }),
      summary("run"),
    ];
    const all = board(cards, { questions: [question] });
    expect(ids(all)).toEqual(["a", "conflict", "b", "role", "run"]);
    expect(numbers(all)).toEqual([1, null, 2, 3, null]);
    const filtered = board(cards, {
      questions: [question],
      filter: { ...EMPTY_TASK_CARD_FILTER, projects: ["Other"] },
    });
    expect(ids(filtered)).toEqual(["b", "role"]);
    expect(numbers(filtered)).toEqual([2, 3]);
    expect(filtered.pendingCount).toBe(4);
  });

  it("opens the first card that needs the user", () => {
    expect(board([summary("run"), confirm("a"), confirm("b")]).firstKey).toBe("home:a");
    expect(board([summary("run")]).firstKey).toBeNull();
  });

  it("puts waiting cards in arrival order and finished cards newest first", () => {
    const result = board([
      summary("later", { status: "waiting", updatedAt: at(10) }),
      summary("sooner", { status: "waiting", updatedAt: at(500) }),
      summary("done-old", { status: "done", finishedAt: at(300) }),
      summary("done-new", { status: "done", finishedAt: at(30) }),
      summary("settled", { status: "done", finishedAt: at(20), settledAt: at(19) }),
      summary("idea", { status: "idea" }),
    ]);
    expect(result.waiting.map((entry) => entry.card.id)).toEqual(["sooner", "later"]);
    expect(result.finished.map((entry) => entry.card.id)).toEqual(["done-new", "done-old"]);
    expect(result.items).toEqual([]);
    expect(result.ideaCount).toBe(1);
  });
});

describe("segments and filters", () => {
  const cards = [
    confirm("confirm"),
    summary("conflict", { status: "conflict" }),
    summary("error", { status: "error", kind: "doc" }),
    summary("check", { status: "check" }),
    summary("run"),
    summary("waiting", { status: "waiting" }),
  ];

  it("counts each segment and hides the other groups inside one", () => {
    const all = board(cards);
    expect(all.segments).toEqual({ all: 5, confirm: 3, running: 1, check: 1 });
    const running = board(cards, { segment: "running" });
    expect(ids(running)).toEqual(["run"]);
    expect(running.waiting).toEqual([]);
  });

  it("says how many cards that need the user sit outside the filter", () => {
    const filter = { ...EMPTY_TASK_CARD_FILTER, kinds: ["doc" as const] };
    expect(board(cards, { filter }).hiddenCount).toBe(3);
    expect(board(cards, { filter, segment: "confirm" }).hiddenCount).toBe(2);
    expect(board(cards, { filter, segment: "running" }).hiddenCount).toBe(1);
    expect(board(cards).hiddenCount).toBe(0);
  });

  it("offers only the kinds and projects that exist", () => {
    const result = board(cards);
    expect(result.kinds).toEqual(["bug", "doc"]);
    expect(result.projects.map((project) => project.title)).toEqual(["VibeBoss"]);
  });
});

describe("just finished", () => {
  const done = summary("done", { status: "done", finishedAt: at(9) });

  it("stays in the list for ten minutes by the clock", () => {
    expect(ids(board([done]))).toEqual(["done"]);
    expect(board([done]).segments).toEqual({ all: 1, confirm: 0, running: 0, check: 0 });
    expect(finishedCardLeavesAt(done)).toBe(now + 60_000);
    const later = board([done], { now: now + 60_000 });
    expect(later.items).toEqual([]);
    expect(later.finished).toHaveLength(1);
  });

  it("does not move while it is open", () => {
    const later = board([done], { now: now + 3_600_000, held: new Set(["home:done"]) });
    expect(ids(later)).toEqual(["done"]);
    expect(later.finished).toEqual([]);
  });
});

describe("card state and levels", () => {
  it("names the running activity and the state that needs the user", () => {
    expect(taskCardState(summary("a", { activity: "merging" }))).toBe("merging");
    expect(taskCardState(summary("a", { status: "confirm", activity: "merging" }))).toBe("confirm");
  });

  it("walks 0, 1, 2, 0 with a question and 0, 2, 0 without", () => {
    expect([0, 1, 2].map((level) => nextTaskCardLevel(level as 0 | 1 | 2, true))).toEqual([
      1, 2, 0,
    ]);
    expect(nextTaskCardLevel(0, false)).toBe(2);
    expect(nextTaskCardLevel(2, false)).toBe(0);
    expect(
      taskCardLevel({ stored: undefined, prompted: true, first: true, reworking: false }),
    ).toBe(1);
    expect(taskCardLevel({ stored: 1, prompted: false, first: false, reworking: false })).toBe(0);
    expect(taskCardLevel({ stored: 0, prompted: false, first: false, reworking: true })).toBe(1);
  });
});

describe("the question and its buttons", () => {
  const buttons = (card: TaskCardSummary) =>
    taskCardPrompt(card)?.buttons.map((button) => [button.id, button.tone]);

  it("offers the usual answers, one primary on the right", () => {
    const card = confirm("a", { ask: ask({ gate: "merge" }), pullRequest: pullRequest() });
    expect(taskCardPrompt(card)?.buttons).toEqual([
      { id: "hold", tone: "secondary", label: null, action: { kind: "option", optionId: "hold" } },
      { id: "merge", tone: "primary", label: null, action: { kind: "option", optionId: "merge" } },
    ]);
  });

  it("solves a conflict through the pull request when nobody asked about it yet", () => {
    const card = summary("a", {
      status: "conflict",
      pullRequest: pullRequest({ state: "conflict" }),
    });
    expect(taskCardPrompt(card)?.buttons.map((button) => button.action)).toEqual([
      { kind: "view", target: "pullRequest" },
      { kind: "pullRequest", action: "resolve" },
    ]);
  });

  it("never colors a choice between designs, and moves the recommended answer right", () => {
    const option = (id: string, role: "primary" | "secondary" | "view") => ({
      id,
      label: id,
      role,
    });
    const pick = ask({
      gate: "pick",
      recommended: "2",
      options: [option("1", "secondary"), option("2", "primary"), option("see", "view")],
    });
    expect(buttons(confirm("a", { ask: pick }))).toEqual([
      ["see", "view"],
      ["1", "secondary"],
      ["2", "secondary"],
    ]);
    const ship = ask({
      gate: "ship",
      recommended: "later",
      options: [option("later", "secondary"), option("now", "primary")],
    });
    expect(buttons(confirm("a", { ask: ship }))).toEqual([
      ["now", "secondary"],
      ["later", "primary"],
    ]);
  });

  it("adds the report to a check once there is one", () => {
    const card = summary("a", { status: "check", ask: ask({ gate: "check" }) });
    expect(taskCardPrompt(card)?.buttons.map((button) => button.action)).toEqual([
      { kind: "rework" },
      { kind: "option", optionId: "accept" },
    ]);
    expect(
      taskCardPrompt({ ...card, hasReport: true })?.buttons.map((button) => button.action),
    ).toEqual([
      { kind: "view", target: "report" },
      { kind: "rework" },
      { kind: "option", optionId: "accept" },
    ]);
  });

  it("asks nothing on a card that is running", () => {
    expect(taskCardPrompt(summary("a"))).toBeNull();
  });
});

describe("pull request and waiting actions", () => {
  it("gives one action at a time", () => {
    const action = (card: TaskCardSummary) =>
      taskCardPullRequestAction(card, card.pullRequest ?? pullRequest());
    const withState = (state: TaskCardPullRequest["state"], over: Partial<TaskCardSummary> = {}) =>
      action(summary("a", { pullRequest: pullRequest({ state }), ...over }));
    expect(withState("conflict")).toBe("resolve");
    expect(withState("checksFailed")).toBe("fix");
    expect(withState("draft")).toBe("ready");
    expect(withState("open")).toBeNull();
    expect(withState("open", { status: "done" })).toBe("merge");
    expect(withState("merged", { status: "done" })).toBeNull();
  });

  it("continues a waiting card the way it was put off", () => {
    const waiting = (
      reason: "user" | "paused" | "time" | "quota" | "hold",
      over: Partial<TaskCardSummary> = {},
    ) =>
      taskCardWaitingAction(
        summary("a", { status: "waiting", waiting: { reason, autoStart: false }, ...over }),
      );
    expect(waiting("user")).toBe("start");
    expect(waiting("quota")).toBe("start");
    expect(waiting("paused")).toBe("resume");
    expect(waiting("time")).toBe("askNow");
    expect(waiting("hold", { pullRequest: pullRequest() })).toBe("merge");
    const heldShip = { reason: "hold", gate: "ship", autoStart: false } as const;
    expect(waiting("hold", { waiting: heldShip, pullRequest: pullRequest() })).toBe("ship");
  });

  it("adopts a real Demo version even if the lead wrote its own pick answers", () => {
    const picking = confirm("a", {
      ask: ask({
        gate: "pick",
        options: [
          { id: "o0", label: "Purple", role: "secondary" },
          { id: "o1", label: "Red", role: "secondary" },
        ],
        demoVersions: [
          { threadId: "t" as never, versionId: "red", label: "Red", draftNumber: 1 },
          { threadId: "t" as never, versionId: "purple", label: "Purple", draftNumber: 2 },
        ],
      }),
    });
    expect(taskCardPrompt(picking)?.buttons.map(({ action }) => action)).toEqual([
      { kind: "view", target: "demo" },
      { kind: "option", optionId: "red" },
      { kind: "option", optionId: "purple" },
    ]);
  });

  it("offers every design of a pick when the lead wrote no answers", () => {
    const versions = ["v1", "v2"].map((versionId) => ({
      threadId: "t" as never,
      versionId,
      label: versionId,
    }));
    const picking = confirm("a", { ask: ask({ gate: "pick", demoVersions: versions }) });
    expect(taskCardPrompt(picking)?.buttons.map(({ id, tone }) => [id, tone])).toEqual([
      ["viewDrafts", "view"],
      ["v1", "secondary"],
      ["v2", "secondary"],
    ]);
  });
});

describe("steps", () => {
  it("shows a mark for each step until the card is finished", () => {
    const card = summary("a", { stepMarks: ["done", "asking", "todo"] });
    expect(taskCardPips(card)).toEqual(["done", "asking", "todo"]);
    expect(taskCardPips({ ...card, status: "done" })).toEqual([]);
  });

  it("numbers steps past a dropped one and marks the current one", () => {
    const rows = taskCardStepRows(
      detail({
        steps: [
          step("a", { state: "done" }),
          step("b", { state: "cut", cutReason: "changed" }),
          step("c"),
          step("d", { gate: "merge", ask: true }),
        ],
      }),
    );
    expect(rows.map((row) => [row.number, row.mark])).toEqual([
      ["1", "done"],
      ["", "cut"],
      ["2", "now"],
      ["3", "none"],
    ]);
  });

  it("marks a phase by the step inside it", () => {
    const rows = taskCardStepRows(
      detail({
        status: "confirm",
        steps: [
          step("p1", { children: [step("a", { state: "done" })] }),
          step("p2", { children: [step("b", { state: "done" }), step("c")] }),
          step("p3", { children: [step("d")] }),
        ],
      }),
    );
    expect(rows.map((row) => row.mark)).toEqual(["done", "waiting", "none"]);
    expect(rows[1]).toMatchObject({ done: 1, total: 2 });
    expect(rows[1]?.children.map((row) => [row.number, row.mark])).toEqual([
      ["2.1", "done"],
      ["2.2", "waiting"],
    ]);
  });

  it("puts members under their step, and one still running under the current step", () => {
    const tree = taskCardTree(
      detail({
        steps: [step("a", { state: "done" }), step("b"), step("c")],
        roles: [
          { name: "backend", state: "done", stepId: "a" },
          { name: "QA", state: "running", stepId: "a" },
          { name: "helper", state: "running" },
        ],
      }),
    );
    expect(tree.steps.map((node) => node.roles.map((role) => role.name))).toEqual([
      ["backend"],
      ["QA"],
      [],
    ]);
    expect(tree.looseRoles.map((role) => role.name)).toEqual(["helper"]);
    expect(tree.steps.map((node) => node.startsOpen)).toEqual([false, true, true]);
  });
});

describe("ideas", () => {
  const idea = (
    id: string,
    priority: "high" | "medium" | "low",
    minutesAgo: number,
    over: Partial<TaskCardSummary> = {},
  ) =>
    summary(id, {
      status: "idea",
      projectId: "project" as never,
      idea: { priority, priorityPinned: false, findings: [], mentionedAt: at(minutesAgo) },
      ...over,
    });
  const entries = mergeTaskCards([
    {
      environmentId: home,
      online: true,
      feed: feed(
        idea("old", "low", 90, { size: "large" }),
        idea("urgent", "high", 60, { projectId: null, projectTitle: "" }),
        idea("new", "low", 5, { size: "small" }),
        summary("task"),
      ),
    },
  ]);
  const ids = (input: Partial<Parameters<typeof taskIdeaBoard>[0]>) =>
    taskIdeaBoard({
      entries,
      filter: { priority: null, project: null },
      sort: "priority",
      ...input,
    }).items.map(({ card }) => card.id);

  it("orders ideas by priority, mention or size, the latest first among equals", () => {
    expect(ids({})).toEqual(["urgent", "new", "old"]);
    expect(ids({ sort: "recent" })).toEqual(["new", "urgent", "old"]);
    expect(ids({ sort: "size" })[2]).toBe("old");
  });

  it("counts priorities within the chosen project, and finds ideas without one", () => {
    const board = taskIdeaBoard({
      entries,
      filter: { priority: "low", project: "" },
      sort: "priority",
    });
    expect(board.items).toEqual([]);
    expect(board.counts).toEqual({ all: 1, high: 1, medium: 0, low: 0 });
    expect(board.total).toBe(3);
    expect(board.oldest?.card.id).toBe("old");
  });
});
