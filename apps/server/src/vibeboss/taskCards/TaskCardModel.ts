import * as Merge from "./TaskCardMergeState.ts";
import * as Schema from "effect/Schema";
import { namedMember } from "../SyncMembers.ts";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2Subagent,
} from "@t3tools/contracts/orchestrationV2";
import type { ProjectId, RunId, ThreadId, EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  TASK_CARD_GATES,
  standingDecisions,
  type TaskCardUpdateInput,
  TaskCardError,
  type TaskCard,
  type TaskCardActivity,
  type TaskCardDraftStep,
  type TaskCardGate,
  type TaskCardGrant,
  type TaskCardPullRequest,
  type TaskCardRole,
  type TaskCardSettings,
  type TaskCardSettingsPatch,
  type TaskCardSize,
  type TaskCardStatus,
  type TaskCardStep,
  type TaskCardSummary,
  type TaskCardUserMessageRef,
} from "@t3tools/contracts/vibebossTaskCards";
import * as DateTime from "effect/DateTime";
import * as Struct from "effect/Struct";

export type Heads = readonly (Pick<TaskCardPullRequest, "host" | "repository" | "number"> & {
  headSha: string;
})[];
export const matches = (actual: string, expected: string) =>
  actual === expected ||
  (/^[a-f0-9]{7,}$/iu.test(expected) && actual.toLowerCase().startsWith(expected.toLowerCase()));
export const qaMismatch = "QA 验过的提交与当前提交不符，请重新验收。";
export const tested = (commits: readonly string[], heads: Heads) =>
  heads.every((h) => commits.some((commit) => matches(h.headSha, commit)));
type Grant = TaskCardGrant & { heads?: Heads; source?: typeof TaskCardUserMessageRef.Type };
type Derived =
  | "status"
  | "activity"
  | "statusLine"
  | "working"
  | "stepMarks"
  | "stepsDone"
  | "stepsTotal"
  | "asksAt"
  | "pullRequest"
  | "pullRequestCount"
  | "grants"
  | "undoableUntil";
export type Source = typeof TaskCardUserMessageRef.Type & {
  createdAt?: string;
  text: string;
  attachments: OrchestrationV2ConversationMessage["attachments"];
};
export type Meta = {
  decisionSeq?: number;
  /** Card-local decision ids belonging to a retractable forward. */
  decisionRecords?: Readonly<Record<string, string>>;
  unrecordedEvent?: { id: string; asked?: boolean; reminded?: boolean };
  lastEvent?: string;
  reportAsked?: boolean;
  landed?: boolean;
  cancelledStep?: string;
  turns?: { last: string; count: number; note: string };
  retry?: readonly { step: string; count: number; eventId: string; hint?: string }[];
  wake?: { kind: "merge" | "retry" | "steps"; text: string; eventId: string };
  merges?: readonly Merge.MergeRequest[];
  sources?: readonly Source[];
  revokedAt?: Partial<Record<TaskCardGate, string>>;
  scheduledAsk?: NonNullable<State["ask"]>;
  openedFrom?: { threadId: ThreadId; messageId?: Source["messageId"] };
  dispatches?: number;
  // The badge expires on first progress. Admission counts the origin until settlement.
  automatic?: boolean;
  queuedAt?: string;
  failedNight?: string;
  // Revision that entered the current status. Tells one conflict from the next.
  statusRevision?: number;
  /** Nothing a plan rests on has changed since this revision. Unset when the last change did. */
  planRevision?: number;
  lastRun?: RunId;
  remote?: Record<string, EnvironmentId>;
  runtime?: { requestId: string; questionId?: string; threadId: ThreadId; multiple?: boolean };
  taskFile?: {
    root: string;
    path: string;
    archive?: string;
    version?: string;
    progressLine?: string;
  };
};
export type Member = TaskCardRole & { title?: string; designRun?: RunId | null };
export function agentFields(task: OrchestrationV2Subagent) {
  const model = task.executedModel ?? task.model ?? task.modelSelection?.model;
  return {
    ...(task.driver ? { driver: task.driver } : {}),
    ...(task.providerInstanceId ? { providerInstanceId: task.providerInstanceId } : {}),
    ...(model ? { model } : {}),
  };
}
export type State = Omit<TaskCard, Derived | "roles"> & {
  roles: readonly Member[];
  stage: "idea" | "draft" | "active" | "waiting" | "done" | "dropped";
  grants: readonly Grant[];
  plannedGates?: readonly TaskCardGate[];
  meta?: Meta;
  reason?: string;
  reworking?: boolean;
  removed?: boolean;
  undo?: { until: string; previous: Omit<State, "undo">; deliveryId?: string };
};
export type Seed = Pick<
  State,
  | "id"
  | "number"
  | "projectId"
  | "projectTitle"
  | "title"
  | "description"
  | "kind"
  | "size"
  | "origin"
  | "stage"
> &
  Partial<
    Pick<
      State,
      | "leadThreadId"
      | "quote"
      | "idea"
      | "provisional"
      | "followed"
      | "plannedGates"
      | "meta"
      | "grants"
    >
  > & {
    at: string;
  };
export const invalid = (detail: string) => new TaskCardError({ code: "invalid_action", detail });

export type Decisions = NonNullable<TaskCardUpdateInput["decided"]>;

export function decide(
  card: State,
  additions: Decisions,
  at: string,
  recordId?: string,
): State | TaskCardError {
  if (!additions.length) return invalid("请写明定过的事。");
  const current = new Set(standingDecisions(card.decisions).map((row) => row.decision.id));
  const decisions = [...(card.decisions ?? [])];
  let seq = card.meta?.decisionSeq ?? decisions.length;
  const records = { ...card.meta?.decisionRecords };
  for (const item of additions) {
    for (const id of item.replaces ?? []) {
      if (!current.delete(id)) return invalid("只能替换这张卡上还有效的决定，请重新读卡。");
    }
    const id = "d" + ++seq;
    decisions.push({ id, at, ...item });
    if (recordId) records[id] = recordId;
  }
  return {
    ...card,
    decisions,
    meta: { ...card.meta, decisionSeq: seq, ...(recordId ? { decisionRecords: records } : {}) },
  };
}

export function retractDecisions(card: State, recordId: string): State {
  const records = { ...card.meta?.decisionRecords };
  const removed = new Map(
    (card.decisions ?? [])
      .filter((d) => records[d.id] === recordId)
      .map((d) => [d.id, d.replaces ?? []]),
  );
  if (!removed.size) return card;
  for (const id of removed.keys()) delete records[id];
  // If the user changed their mind again, keep the older history under the latest choice.
  const decisions = card
    .decisions!.filter((d) => !removed.has(d.id))
    .map((d) =>
      d.replaces ? { ...d, replaces: d.replaces.flatMap((id) => removed.get(id) ?? [id]) } : d,
    );
  return { ...card, decisions, meta: { ...card.meta, decisionRecords: records } };
}

export function patchSettings(
  settings: TaskCardSettings,
  patch: TaskCardSettingsPatch,
): TaskCardSettings {
  if (patch.kind === "directCards") return { ...settings, directCards: patch.directCards };
  if (patch.kind === "retries") return { ...settings, retries: patch.retries };
  const others = settings.projects.filter((p) => p.projectId !== patch.projectId);
  if (patch.kind === "resetProject") return { ...settings, projects: others };
  const { gate, size, ask, projectId } = patch;
  const gates =
    projectId === null
      ? { ...settings.gates, [gate]: { ...settings.gates[gate], [size]: ask } }
      : settings.gates;
  const projects = [...others];
  if (projectId !== null) {
    const cells =
      settings.projects
        .find((p) => p.projectId === projectId)
        ?.cells.filter((c) => c.gate !== gate || c.size !== size) ?? [];
    projects.push({ projectId, cells: [...cells, { gate, size, ask }] });
  }
  return {
    ...settings,
    gates,
    projects: projects.flatMap((p) => {
      const cells = p.cells.filter((c) => gates[c.gate][c.size] !== c.ask);
      return cells.length ? [{ ...p, cells }] : [];
    }),
  };
}

function stamp(
  settings: TaskCardSettings,
  projectId: ProjectId | null,
  size: TaskCardSize,
  previous: State["gates"] = [],
) {
  const cells = settings.projects.find((p) => p.projectId === projectId)?.cells;
  return TASK_CARD_GATES.flatMap((gate) => {
    const pinned = previous.find((g) => g.gate === gate && g.pinned);
    if (pinned) return [pinned];
    const ask =
      cells?.find((c) => c.gate === gate && c.size === size)?.ask ?? settings.gates[gate][size];
    return ask === null ? [] : [{ gate, ask, pinned: false }];
  });
}
/** The card a user asks for in a lead's conversation. Only the lead knows what is already done. */
export const requested = (
  id: string,
  projectId: ProjectId,
  projectTitle: string,
  title: string,
): Omit<Seed, "at" | "number"> => ({
  id,
  projectId,
  projectTitle,
  title: title.slice(0, 300).trim(),
  description: title.slice(0, 6000).trim(),
  stage: "active",
  origin: "lead",
  size: "small",
  kind: "improve",
  provisional: true,
  meta: {
    wake: {
      kind: "steps",
      eventId: id,
      text: "用户给这条会话建了任务卡。请用 task_card_update 写清标题、描述和全部步骤，做完的也要写上，再用 finish 勾掉，然后接着做。",
    },
  },
});
export function create(input: Seed, settings: TaskCardSettings): State {
  const { at, ...seed } = input;
  return {
    leadThreadId: null,
    provisional: false,
    followed: seed.origin === "superAgent",
    ...seed,
    idea:
      seed.idea ??
      (seed.stage === "idea"
        ? { priority: "medium", priorityPinned: false, findings: [], mentionedAt: at }
        : null),
    gates: stamp(settings, seed.projectId, seed.size),
    steps: [],
    changes: [],
    grants: seed.grants ?? [],
    roles: [],
    picks: [],
    pullRequests: [],
    planVersion: 1,
    revision: 1,
    qa: null,
    report: null,
    ask: null,
    waiting: null,
    lead: null,
    unread: false,
    reworkCount: 0,
    settledAt: null,
    startedAt: seed.stage === "active" ? at : null,
    finishedAt: null,
    createdAt: at,
    updatedAt: at,
  };
}

export const isError = Schema.is(TaskCardError);
const pending = (step: TaskCardStep) => step.state !== "done" && step.state !== "cut";
function phase(step: TaskCardStep): TaskCardStep {
  if (!step.children?.length || !pending(step)) return step;
  const remaining = step.children.filter((s) => s.state !== "cut");
  const state = !remaining.length
    ? "cut"
    : remaining.every((s) => s.state === "done")
      ? "done"
      : remaining.some((s) => s.state === "failed")
        ? "failed"
        : remaining.some((s) => s.state !== "todo")
          ? "doing"
          : step.state;
  return { ...step, state };
}
export function currentStep(steps: readonly TaskCardStep[]) {
  const open = steps.map(phase).filter(pending);
  const step = open.find((s) => s.state === "doing") ?? open[0];
  return step?.children?.find((s) => s.state === "doing") ?? step?.children?.find(pending) ?? step;
}
const allSteps = (steps: readonly TaskCardStep[]): TaskCardStep[] =>
  steps.flatMap((s) => (s.state === "cut" ? [] : [s, ...(s.children ?? [])]));

export function readyToFinish(c: State) {
  return (
    c.stage === "active" &&
    !c.provisional &&
    !c.ask &&
    c.qa?.verdict !== "failed" &&
    c.steps.some((s) => s.state !== "cut") &&
    !currentStep(c.steps) &&
    !c.roles.some((r) => r.state === "running") &&
    c.pullRequests.every((p) => p.state === "merged" || p.state === "closed")
  );
}

export function completeIfReady(c: State, at: string): State {
  if (!(c.report || c.meta?.landed) || !readyToFinish(c)) return c;
  return {
    ...Struct.omit(c, ["unrecorded", "reason", "undelivered", "undo"]),
    stage: "done",
    finishedAt: at,
    unread: true,
    waiting: null,
    reworking: false,
    lead: c.lead ? { ...c.lead, running: false } : null,
    meta: Struct.omit(c.meta ?? {}, [
      "wake",
      "retry",
      "unrecordedEvent",
      "cancelledStep",
      "turns",
      "reportAsked",
      "landed",
    ]),
  };
}
function covers(a: Heads, b: Heads) {
  const keys = (list: Heads) =>
    new Set(list.map((h) => [h.host, h.repository, h.number, h.headSha].join("\n")));
  const expected = keys(a);
  return (
    b.length > 0 &&
    expected.size === a.length &&
    keys(b).size === b.length &&
    [...keys(b)].every((key) => expected.has(key))
  );
}
function granted(card: State, gate: TaskCardGate, heads: Heads) {
  return card.grants.some(
    (g) =>
      g.gate === gate &&
      (g.scope === "standing" ||
        (gate !== "merge" && gate !== "conflict" && gate !== "ship") ||
        (gate === "ship" &&
          card.pullRequests.every((p) => p.state === "closed" || p.state === "merged")) ||
        covers(g.heads ?? [], heads)),
  );
}
export function consume(s: State, at: string, gates: readonly TaskCardGate[]): State {
  const used = s.grants.filter((g) => g.scope === "once" && gates.includes(g.gate));
  return used.length
    ? expire(
        { ...s, grants: s.grants.filter((g) => !used.includes(g)) },
        at,
        used.map((g) => g.gate),
      )
    : s;
}
function expire(s: State, at: string, gates: readonly TaskCardGate[]): State {
  const revokedAt = { ...s.meta?.revokedAt };
  for (const gate of gates) revokedAt[gate] = at;
  const next = { ...s, meta: { ...s.meta, revokedAt } };
  return gates.includes("merge") ? Merge.transition(next, [], at, { kind: "reset" }) : next;
}
export function rework(s: State, at: string, activeRequest = false): State {
  s = expire(s, at, TASK_CARD_GATES);
  const next = {
    ...s,
    qa: null,
    reworking: true,
    reworkCount: s.reworkCount + 1,
    planVersion: s.planVersion + 1,
    grants: s.grants.filter((g) => g.scope === "standing"),
  };
  if (activeRequest) return { ...next, ask: s.ask?.gate === "merge" ? null : s.ask };
  return {
    ...Struct.omit(next, ["undo", "reason"]),
    stage: "active",
    settledAt: null,
    finishedAt: null,
    ask: null,
    waiting: null,
    report: null,
    meta: Struct.omit(s.meta ?? {}, ["scheduledAsk", "landed", "reportAsked", "wake"]),
  };
}
export const clean = (s: string) => s.replace(/[\s\p{P}]/gu, "");
const clauseEnd = /(?<=[，。、！？；：,.!?;:…\r\n\u2028\u2029])/u;
// What the user put in quotation marks is theirs to pass on, but it approves nothing by itself.
const spokenPart = new RegExp(clauseEnd.source + '|(?<=[「『“"])|(?=[」』”"])', "u");
// Compare normalized text but retain the original clause for correction.
export function incompleteQuote(source: Source, key: string, parts = clauseEnd) {
  const text = clean(source.text);
  const first = text.indexOf(key);
  const boundaries = new Set([0]);
  let offset = 0,
    original = "";
  for (const part of source.text.split(parts)) {
    const start = offset;
    offset += clean(part).length;
    if (start < first + key.length && offset > first) original += part;
    boundaries.add(offset);
  }
  for (const start of boundaries) {
    if (boundaries.has(start + key.length) && text.startsWith(key, start)) return;
  }
  return original.trim();
}

export function tellSource(messages: readonly Source[], quote: string) {
  const key = clean(quote);
  const source = key ? messages.findLast((s) => clean(s.text).includes(key)) : undefined;
  // A paraphrase stays attributed to the agent. A truncated quote must not be sent.
  if (source && incompleteQuote(source, key, spokenPart) !== undefined)
    return new TaskCardError({ code: "forbidden", detail: "转达要用完整的一句。" });
  return source;
}
export function verified(sources: readonly Source[], quote: string) {
  const key = clean(quote);
  return key
    ? (sources.findLast((s) => clean(s.text) === key) ??
        (Array.from(key).length >= 2
          ? sources.findLast((s) => clean(s.text).includes(key))
          : undefined))
    : undefined;
}
export function sources(old: readonly Source[] | undefined, add: readonly Source[]) {
  return [...new Map([...(old ?? []), ...add].map((s) => [s.messageId, s])).values()];
}
export function holdShip(s: State, at: string): State {
  s = expire(s, at, ["ship"]);
  return {
    ...s,
    ask: null,
    stage: "waiting",
    grants: s.grants.filter((g) => g.gate !== "ship"),
    waiting: { reason: "hold", gate: "ship", autoStart: false },
  };
}
export function currentHeads(card: State): Heads {
  const prs = card.pullRequests.filter((pr) => pr.state !== "closed" && pr.state !== "merged");
  if (prs.some((pr) => !pr.headSha)) return [];
  return prs.map((pr) => ({ ...pr, headSha: pr.headSha ?? "" }));
}
export function needsAnswer(
  card: State,
  gate: TaskCardGate,
  step?: TaskCardStep,
  heads = currentHeads(card),
) {
  if (gate === "merge" && card.provisional) {
    return !card.grants.some(
      (g) => g.gate === gate && g.scope === "once" && covers(g.heads ?? [], heads),
    );
  }
  if (granted(card, gate, heads) || (gate === "conflict" && granted(card, "merge", heads)))
    return false;
  return step?.ask ?? card.gates.find((g) => g.gate === gate)?.ask ?? true;
}
function visibleGates(card: State, steps: readonly TaskCardStep[]) {
  const planned = steps.length
    ? allSteps(steps).flatMap((s) => (s.gate && s.state !== "cut" ? [s.gate] : []))
    : (card.plannedGates ??
      (card.kind === "doc" || card.kind === "research"
        ? []
        : card.size === "large"
          ? ["plan", "merge"]
          : ["merge"]));
  return card.gates.filter((g) => planned.includes(g.gate));
}
export const canContinue = (c: State) =>
  c.waiting?.reason === "paused" || c.waiting?.reason === "blocked";
export function normalize(card: State): State {
  if (card.qa && !card.qa.commits) card = { ...card, qa: { ...card.qa, commits: [] } };
  card = Merge.transition(card, [], card.updatedAt);
  return card.stage === "active" || card.stage === "waiting" ? { ...card, settledAt: null } : card;
}
function asksAt(card: State, steps: readonly TaskCardStep[]) {
  if (card.stage === "done" || card.stage === "dropped") return [];
  const all = allSteps(steps);
  return TASK_CARD_GATES.filter((gate) => {
    if (!card.gates.some((g) => g.gate === gate)) return false;
    const matches = all.filter((s) => s.gate === gate);
    if (matches.length) return matches.some((s) => pending(s) && needsAnswer(card, gate, s));
    return needsAnswer(card, gate);
  });
}

function status(card: State, step?: TaskCardStep): TaskCardStatus {
  if (card.stage !== "active") return card.stage;
  if (card.undelivered || card.ask?.gate === "error") return "error";
  if (card.ask) {
    switch (card.ask.gate) {
      case "approve":
      case "conflict":
      case "check":
        return card.ask.gate;
      default:
        return "confirm";
    }
  }
  if (card.pullRequests.some((pr) => pr.state === "conflict")) return "conflict";
  if (
    card.pullRequests.some((pr) => pr.state === "checksFailed") ||
    (step?.state === "failed" && !card.reworking && card.qa?.verdict !== "failed")
  )
    return "error";
  if (card.qa?.verdict === "needsUser") return "check";
  return "running";
}
function activity(card: State): TaskCardActivity | undefined {
  if (card.pullRequests.some((p) => p.state === "resolving")) return "resolving";
  if (card.pullRequests.some((p) => p.state === "merging")) return "merging";
  if (card.reworking || card.qa?.verdict === "failed") return "reworking";
  return undefined;
}
function line(text?: string | null) {
  return text?.trim().slice(0, 300).trimEnd() || null;
}
function statusLine(card: State, state: TaskCardStatus, step?: TaskCardStep) {
  switch (state) {
    case "idea":
    case "draft":
      return line(card.description);
    case "done":
      return line(card.report?.outcome);
    case "waiting":
      return line(card.waiting?.note);
    case "running":
      return line(card.reason ?? step?.title);
    default:
      return line(card.ask?.question ?? card.reason);
  }
}
function primaryPr(prs: readonly TaskCardPullRequest[]) {
  return (
    prs.find((p) => p.state === "conflict") ??
    prs.find((p) => p.state === "checksFailed") ??
    prs.find((p) => p.state !== "closed" && p.state !== "merged") ??
    prs[0] ??
    null
  );
}
export function toCard(input: State): TaskCard {
  let card = normalize(input);
  const queued = card.meta?.merges?.filter(Merge.pending);
  const target = Merge.question(card);
  if (queued?.length)
    card = {
      ...card,
      pullRequests: card.pullRequests.map((p) =>
        p.state !== "merged" && p.state !== "closed" && queued.some((q) => Merge.includesPr(q, p))
          ? { ...p, state: "merging" }
          : p,
      ),
    };
  const {
    stage: _stage,
    plannedGates: _planned,
    meta: _meta,
    undo,
    grants,
    reason: _reason,
    reworking: _reworking,
    removed: _removed,
    ...rest
  } = card;
  const steps = card.steps.map(phase);
  const current = currentStep(steps);
  const state = status(card, current);
  const action = state === "running" ? activity(card) : undefined;
  const gates = visibleGates(card, steps);
  // Keep every assignment for stats. A designer can deliver several drafts on one step.
  const latest = new Map<string, TaskCardRole>();
  const failedDraft = new Map<string, string>();
  for (const { title, designRun, ...r } of card.roles) {
    const member = namedMember(title) ?? r.threadId ?? r.taskId ?? latest.size;
    const step = r.stepId ?? "";
    if (designRun === undefined) {
      latest.set(`${step}:${member}`, r);
      continue;
    }
    const group = `${step}:${r.name}`;
    const previous = failedDraft.get(group);
    if (previous) latest.delete(previous);
    const draft = `draft:${step}:${r.threadId ?? r.taskId ?? latest.size}`;
    if (r.state === "failed") failedDraft.set(group, draft);
    else failedDraft.delete(group);
    latest.set(draft, r);
  }
  const roles = [...latest.values()];
  const workers = roles.filter((r) => r.state === "running");
  const lead = card.lead?.running && (workers.length > 0 || current?.state === "doing");
  const asked = card.ask
    ? (allSteps(steps).find((s) => s.gate === card.ask?.gate && pending(s)) ?? current)
    : undefined;
  return {
    ...rest,
    roles,
    steps,
    status: state,
    ...(action ? { activity: action } : {}),
    statusLine: statusLine(card, state, current),
    gates,
    stepMarks: steps.flatMap((s): TaskCardSummary["stepMarks"] =>
      s.state === "cut"
        ? []
        : [
            asked && (asked.id === s.id || s.children?.some((child) => child.id === asked.id))
              ? "asking"
              : s.state,
          ],
    ),
    working: [
      ...(lead
        ? [{ name: "", lead: true as const, ...(current ? { doing: current.title } : {}) }]
        : []),
      ...workers.map((r) => {
        const doing = line(r.brief);
        return { name: r.name, ...(doing ? { doing } : {}) };
      }),
    ],
    stepsDone: steps.filter((s) => s.state === "done").length,
    stepsTotal: steps.filter((s) => s.state !== "cut").length,
    asksAt: asksAt({ ...card, gates }, steps),
    pullRequest:
      (target &&
        card.pullRequests.find((p) => p.number === target.number && Merge.includesPr(target, p))) ??
      primaryPr(card.pullRequests),
    pullRequestCount: card.pullRequests.length,
    grants: grants.map(({ gate, scope, quote, at }) => ({ gate, scope, quote, at })),
    ...(card.report ? { hasReport: true as const } : {}),
    ...(undo ? { undoableUntil: undo.until } : {}),
  };
}
export function forAgent(s: State) {
  const card = summary(toCard(s));
  const rows =
    card.status === "done" || card.status === "dropped" ? [] : standingDecisions(s.decisions);
  return {
    ...card,
    ...(rows.length
      ? {
          decisionCount: rows.length,
          latestDecisions: rows.slice(0, 3).map(({ decision: { id, text } }) => ({ id, text })),
        }
      : {}),
  };
}
export const summary = (card: TaskCard): TaskCardSummary =>
  Struct.omit(card, [
    "decisions",
    "description",
    "steps",
    "gates",
    "changes",
    "qa",
    "report",
    "picks",
    "grants",
    "roles",
    "lead",
    "pullRequests",
    "undelivered",
    "unrecorded",
    "undoableUntil",
  ]);

export function resize(
  card: State,
  size: TaskCardSize,
  settings: TaskCardSettings,
  at: string,
  projectId = card.projectId,
): State {
  if (size === card.size && projectId === card.projectId && !card.provisional) return card;
  const reset = projectId !== card.projectId || (size === "large" && card.size !== "large");
  if (reset) card = expire(card, at, ["merge", "ship"]);
  const gates = stamp(settings, projectId, size, card.gates);
  const restamp = (s: TaskCardStep): TaskCardStep => {
    const ask = s.gate ? (gates.find((g) => g.gate === s.gate)?.ask ?? true) : false;
    return {
      ...s,
      ...(s.askPinned || !pending(s) ? {} : { ask }),
      ...(s.children ? { children: s.children.map(restamp) } : {}),
    };
  };
  return {
    ...Merge.transition(card, [], at, { kind: "reset" }),
    projectId,
    size,
    gates,
    steps: card.steps.map(restamp),
    qa: null,
    ask: null,
    grants: reset ? [] : card.grants.filter((g) => g.scope === "standing"),
  };
}

export function replan(
  card: State,
  input: {
    size: TaskCardSize;
    steps: readonly TaskCardDraftStep[];
    cutReason?: string;
    quote?: string;
  },
  settings: TaskCardSettings,
  at: string,
): State | TaskCardError {
  const next = resize(card, input.size, settings, at);
  const previous = next.steps.map(phase);
  const numberOf = (id: string) => Number(id.slice(1)) || 0;
  const withChildren = <T extends { children?: readonly unknown[] | undefined }>(
    steps: readonly T[],
  ) => steps.flatMap((s) => [s, ...((s.children ?? []) as readonly T[])]);
  const taken = new Set(withChildren(previous).map((s) => s.id));
  const last = Math.max(0, ...Array.from(taken, numberOf));
  // A lead may count on from the last step, so that the same call can tick its new ones. Any other
  // unknown number is a step it remembers wrong.
  const unknown = previous.length
    ? withChildren(input.steps).flatMap((s) => (s.id && !taken.has(s.id) ? [s.id] : []))
    : [];
  const isNext = (id: string) =>
    /^s\d+$/u.test(id) && numberOf(id) > last && numberOf(id) <= last + unknown.length;
  let serial = last + unknown.length;
  const removed: string[] = [],
    added: string[] = [];
  const revise = (
    old: readonly TaskCardStep[],
    drafts: readonly TaskCardDraftStep[],
  ): TaskCardStep[] | TaskCardError => {
    const keep = new Set(drafts.flatMap((s) => (s.id ? [s.id] : [])));
    const remaining = new Map(old.filter(pending).map((s) => [s.id, s]));
    const retained = old.map((s) => {
      if (!pending(s) || keep.has(s.id)) return s;
      removed.push(s.title);
      return {
        ...s,
        state: "cut" as const,
        ...(input.cutReason ? { cutReason: input.cutReason } : {}),
      };
    });
    const steps = retained.filter((s) => !pending(s));
    const done = new Set(steps.filter((s) => s.state === "done").map((s) => s.id));
    for (const draft of drafts) {
      if (draft.id && done.delete(draft.id)) {
        const previous = steps.find((s) => s.id === draft.id);
        if (
          draft.children?.some(
            (c) =>
              !c.id ||
              !previous?.children?.some(
                (s) => s.id === c.id && s.state === "done" && s.title === c.title,
              ),
          )
        )
          return invalid("阶段已经完成，新增工作请另建步骤。");
        continue;
      }
      const prior = draft.id ? remaining.get(draft.id) : undefined;
      if (previous.length && draft.id && !prior && (taken.has(draft.id) || !isNext(draft.id)))
        return invalid("步骤重复、已取消或不属于当前阶段。");
      if (prior) remaining.delete(prior.id);
      const id = prior?.id ?? (previous.length && draft.id ? draft.id : "s" + ++serial);
      taken.add(id);
      if (!prior) added.push(draft.title);
      const gate = draft.gate ?? prior?.gate;
      if (prior && gate !== prior.gate) return invalid("步骤类型发生变化，请创建新步骤。");
      const ask =
        prior?.ask ?? (gate ? (next.gates.find((g) => g.gate === gate)?.ask ?? true) : false);
      const step: TaskCardStep = {
        ...prior,
        id,
        title: draft.title,
        ask,
        state: prior?.state ?? "todo",
        ...(gate ? { gate } : {}),
      };
      if (prior?.children || draft.children?.length) {
        const children = revise(prior?.children ?? [], draft.children ?? []);
        if (isError(children)) return children;
        steps.push(phase({ ...step, children }));
      } else steps.push(step);
    }
    return steps;
  };
  // Acceptance asks only when the user turned it on, so a plan that leaves it out gets the step.
  const withCheck = (steps: TaskCardStep[]) => {
    const open = allSteps(steps).filter((s) => pending(s) && !s.children?.length);
    if (
      !next.gates.some((g) => g.gate === "check" && g.ask) ||
      open.some((s) => s.gate === "check") ||
      open.every((s) => s.gate === "merge" || s.gate === "ship")
    )
      return steps;
    const check: TaskCardStep = {
      id: "s" + ++serial,
      title: "验收",
      gate: "check",
      ask: true,
      state: "todo",
    };
    added.push(check.title);
    const before = steps.findIndex(
      (s) => pending(s) && allSteps([s]).some((x) => x.gate === "merge" || x.gate === "ship"),
    );
    return before < 0 ? [...steps, check] : steps.toSpliced(before, 0, check);
  };
  const revised = revise(previous, input.steps);
  if (isError(revised)) return revised;
  const steps = withCheck(revised);
  const reset = Merge.transition(next, [], at, { kind: "reset" });
  return {
    ...Struct.omit(reset, ["undo"]),
    meta: Struct.omit(reset.meta ?? {}, ["reportAsked", "landed"]),
    steps,
    ask: null,
    qa: null,
    provisional: false,
    planVersion: card.steps.length ? card.planVersion + 1 : card.planVersion,
    grants: next.grants.filter((g) => g.scope === "standing"),
    changes: card.steps.length
      ? [...card.changes, { added, removed, at, quote: input.quote ?? null }]
      : card.changes,
  };
}

export function setAsk(
  card: State,
  target: { stepId: string } | { gate: TaskCardGate },
  ask: boolean,
  at: string,
  revoke = false,
): State | TaskCardError {
  const step =
    "stepId" in target ? allSteps(card.steps).find((s) => s.id === target.stepId) : undefined;
  const gate = "gate" in target ? target.gate : step?.gate;
  if (
    !revoke &&
    card.ask &&
    (card.ask.gate === gate || (step?.id === currentStep(card.steps)?.id && step !== undefined))
  )
    return invalid("这一步正在等答复，不能切换确认方式。");
  let found = false;
  const pin = (step: TaskCardStep): TaskCardStep => {
    if (!pending(step)) return step;
    const match = "stepId" in target ? target.stepId === step.id : target.gate === step.gate;
    if (match) found = true;
    return {
      ...step,
      ...(match ? { ask, askPinned: true as const } : {}),
      ...(step.children ? { children: step.children.map(pin) } : {}),
    };
  };
  const gates = card.gates.map((g) => {
    if (g.gate !== gate || ("stepId" in target && (!step || !pending(step)))) return g;
    found = true;
    return { ...g, ask, pinned: true };
  });
  const steps = card.steps.map(pin);
  return found || revoke
    ? {
        ...(gate && ask ? expire(card, at, [gate]) : card),
        gates,
        steps,
        grants: ask ? card.grants.filter((g) => g.gate !== gate) : card.grants,
      }
    : invalid("这一步已结束或不存在。");
}

export function mergeBlock(card: State | "asking" | "ambiguous" | null, heads: Heads | null) {
  if (!card || typeof card === "string") return card;
  if (card.stage !== "active") return "inactive";
  if (!heads?.length || heads.some((h) => !h.headSha)) return "unknown_heads";
  const steps = allSteps(card.steps.map(phase)).filter((s) => s.state !== "cut");
  const merge = steps.find((s) => s.gate === "merge" && pending(s));
  if (
    (merge ? steps.slice(0, steps.indexOf(merge)) : steps).some(
      (s) => pending(s) && !s.children?.length,
    )
  )
    return "steps";
  const qa = card.qa;
  if (!qa || qa.verdict !== "passed" || (qa.selfChecked && card.size !== "small")) return "qa";
  if (qa.planVersion !== card.planVersion) return "qa_plan";
  if (!tested(qa.commits ?? [], heads)) return "qa_heads";
  return needsAnswer(card, "merge", merge, heads) ? "authorization" : null;
}

export type Move = "later" | "start" | "resume" | "recall" | "drop" | "restore";
export function withUndo(card: State, next: State, at: string, deliveryId?: string): State {
  const until = DateTime.formatIso(DateTime.add(DateTime.makeUnsafe(at), { seconds: 15 }));
  return {
    ...next,
    undo: { previous: Struct.omit(card, ["undo"]), until, ...(deliveryId ? { deliveryId } : {}) },
  };
}
export function move(card: State, to: Move, at: string, reason?: string): State | TaskCardError {
  const next = Struct.omit(card, ["undo", "reason"]);
  switch (to) {
    case "later": {
      if (card.stage === "done" || card.stage === "dropped")
        return invalid("已结束的任务不能暂停。");
      const queued = card.stage === "idea" || card.stage === "draft";
      return withUndo(
        card,
        {
          ...Merge.transition(next, [], at, { kind: "reset" }),
          stage: "waiting",
          ...(queued ? { meta: { ...card.meta, queuedAt: at } } : {}),
          waiting: {
            reason: queued ? "user" : "paused",
            ...(reason ? { note: reason } : {}),
            autoStart: queued,
          },
        },
        at,
      );
    }
    case "resume":
    case "start":
      if (card.stage !== "waiting") return invalid("任务没有在等待。");
      if (to === "resume" && !card.leadThreadId && !card.startedAt)
        return invalid("未派出的任务请先开始。");
      return { ...next, stage: "active", waiting: null, startedAt: card.startedAt ?? at };
    case "recall":
      if (card.stage !== "active" && card.stage !== "waiting") return invalid("这张卡不能撤回。");
      return withUndo(
        card,
        {
          ...expire(next, at, ["merge", "ship"]),
          stage: "idea",
          waiting: null,
          ask: null,
          qa: null,
          grants: [],
          reworking: false,
          idea: card.idea ?? {
            priority: "medium",
            priorityPinned: false,
            findings: [],
            mentionedAt: at,
          },
        },
        at,
      );
    case "drop":
      if (card.stage === "done" || card.stage === "dropped") return invalid("任务已结束。");
      return withUndo(
        card,
        {
          ...next,
          stage: "dropped",
          reworking: false,
          waiting: null,
          ask: null,
          grants: card.grants.filter((g) => g.scope === "standing"),
          ...(reason ? { reason } : {}),
        },
        at,
      );
    case "restore":
      if (card.stage !== "dropped") return invalid("只能恢复已取消的任务。");
      return {
        ...next,
        settledAt: null,
        stage: "waiting",
        waiting: { reason: "user", autoStart: false },
      };
  }
}
export function undo(card: State, at: string): State | TaskCardError {
  if (!card.undo || card.undo.until <= at) return invalid("已超过可撤回时间。");
  const previous = Merge.transition(card.undo.previous, [], at, { kind: "reset" });
  return {
    ...previous,
    ...(card.decisions ? { decisions: card.decisions } : {}),
    meta: {
      ...previous.meta,
      ...(card.meta?.decisionSeq ? { decisionSeq: card.meta.decisionSeq } : {}),
      ...(card.meta?.decisionRecords ? { decisionRecords: card.meta.decisionRecords } : {}),
      ...(card.meta?.taskFile ? { taskFile: card.meta.taskFile } : {}),
    },
    lead: card.lead,
    leadThreadId: card.leadThreadId,
    roles: card.roles,
    pullRequests: card.pullRequests,
    revision: card.revision,
    updatedAt: at,
    unread: card.unread,
    followed: card.followed,
  };
}
