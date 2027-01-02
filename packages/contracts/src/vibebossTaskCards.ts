// Task cards: the one record of what is being done, for project leads and the Super Agent alike.
// A card lives on the machine that does the work. Clients merge the machines they are connected to.
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

import { EnvironmentAuthorizationError } from "./auth.ts";
import {
  EnvironmentId,
  IsoDateTime,
  MessageId,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import { ThreadPullRequestKey } from "./threadPullRequest.ts";

const short = (limit: number) => TrimmedNonEmptyString.check(Schema.isMaxLength(limit));
const Id = short(128);
/** Agents make up the ids of their own requests, at any length. One too long would stop every card. */
const AskId = TrimmedNonEmptyString;
const Line = short(300);
const Text = short(6000);

/** Random, so it names one card across every machine. */
export const TaskCardId = short(64);
/** Short and never reused within a card, such as "s4". Titles and positions change, this does not. */
export const TaskCardStepId = short(16);
/** A month as people page through it, such as "2027-01". */
export const TaskCardMonth = Schema.String.check(Schema.isPattern(/^\d{4}-(?:0[1-9]|1[0-2])$/));
/** Points at a card from another machine's conversation or store. */
export const TaskCardRef = Schema.Struct({ environmentId: EnvironmentId, id: TaskCardId });
export type TaskCardRef = typeof TaskCardRef.Type;

export const TASK_CARD_KINDS = ["bug", "improve", "feature", "doc", "research"] as const;
export const TaskCardKind = Schema.Literals(TASK_CARD_KINDS);
export type TaskCardKind = typeof TaskCardKind.Type;

export const TASK_CARD_SIZES = ["small", "medium", "large"] as const;
export const TaskCardSize = Schema.Literals(TASK_CARD_SIZES);
export type TaskCardSize = typeof TaskCardSize.Type;

/** Rows of the "ask me first" table, in the order a task meets them. */
export const TASK_CARD_GATES = [
  "dispatch",
  "plan",
  "pick",
  "check",
  "conflict",
  "merge",
  "ship",
] as const;
export const TaskCardGate = Schema.Literals(TASK_CARD_GATES);
export type TaskCardGate = typeof TaskCardGate.Type;
/** The gates a step can carry. Dispatch and conflicts are met outside the step list. */
export const TaskCardStepGate = Schema.Literals(["plan", "pick", "check", "merge", "ship"]);
export type TaskCardStepGate = typeof TaskCardStepGate.Type;

export const TaskCardStepState = Schema.Literals(["todo", "doing", "done", "failed", "cut"]);
export type TaskCardStepState = typeof TaskCardStepState.Type;

const stepFields = {
  id: TaskCardStepId,
  title: Line,
  state: TaskCardStepState,
  gate: Schema.optionalKey(TaskCardStepGate),
  /** Stops for the user when the card reaches this step. */
  ask: Schema.Boolean,
  /** True once the user set `ask` on this step; settings and size changes no longer move it. */
  askPinned: Schema.optionalKey(Schema.Literal(true)),
  /** What the finished step produced. */
  note: Schema.optionalKey(Text),
  /** Why the step was dropped. */
  cutReason: Schema.optionalKey(Line),
  doneAt: Schema.optionalKey(IsoDateTime),
} as const;
export const TaskCardLeafStep = Schema.Struct(stepFields);
export type TaskCardLeafStep = typeof TaskCardLeafStep.Type;
/** A step with children is a phase. Phases never nest. */
export const TaskCardStep = Schema.Struct({
  ...stepFields,
  children: Schema.optionalKey(Schema.Array(TaskCardLeafStep)),
});
export type TaskCardStep = typeof TaskCardStep.Type;

/** Computed by the server from the steps, the open question, the thread and the pull request. */
export const TaskCardStatus = Schema.Literals([
  "idea",
  "draft",
  "running",
  "confirm",
  "approve",
  "conflict",
  "error",
  "check",
  "waiting",
  "done",
  "dropped",
]);
export type TaskCardStatus = typeof TaskCardStatus.Type;
/** Replaces the "running" label while one of these is under way. */
export const TaskCardActivity = Schema.Literals(["resolving", "merging", "reworking"]);
export type TaskCardActivity = typeof TaskCardActivity.Type;

export const TaskCardPullRequest = Schema.Struct({
  ...ThreadPullRequestKey.fields,
  title: Schema.String,
  url: Schema.String,
  baseBranch: Schema.String,
  headBranch: Schema.String,
  state: Schema.Literals([
    "open",
    "draft",
    "closed",
    "merged",
    "conflict",
    "resolving",
    "merging",
    "checksFailed",
  ]),
  /** Null until the host answered. Merging always reads the current commit first. */
  headSha: Schema.NullOr(Schema.String),
  changedFiles: Schema.NullOr(NonNegativeInt),
  additions: Schema.NullOr(NonNegativeInt),
  deletions: Schema.NullOr(NonNegativeInt),
  checks: Schema.NullOr(
    Schema.Struct({
      state: Schema.Literals(["passed", "failed", "pending"]),
      passed: NonNegativeInt,
      total: NonNegativeInt,
    }),
  ),
  conflictFiles: Schema.optionalKey(NonNegativeInt),
});
export type TaskCardPullRequest = typeof TaskCardPullRequest.Type;
/** One action at a time: conflicts first, then failed checks, then readiness, then merge. */
export const TaskCardPrAction = Schema.Literals(["resolve", "fix", "ready", "merge", "hold"]);
export type TaskCardPrAction = typeof TaskCardPrAction.Type;

/** One submitted design to choose from, in the order it is numbered on screen. */
export const TaskCardDemoVersion = Schema.Struct({
  threadId: ThreadId,
  versionId: Schema.String,
  label: short(60),
  draftNumber: Schema.optionalKey(PositiveInt),
});
export type TaskCardDemoVersion = typeof TaskCardDemoVersion.Type;
/** Answers the server offers itself. Clients word them in the user's language. */
const TASK_CARD_ANSWERS = [
  "merge",
  "hold",
  "resolve",
  "viewPr",
  "accept",
  "rework",
  "approve",
  "reject",
  "ship",
  "viewResult",
  "viewDrafts",
  "retry",
  "stop",
  "useReturned",
] as const;
export type TaskCardAnswer = (typeof TASK_CARD_ANSWERS)[number];
export const TaskCardAskOption = Schema.Struct({
  id: short(64),
  /** Missing when `id` is one of TASK_CARD_ANSWERS. */
  label: Schema.optionalKey(short(40)),
  role: Schema.Literals(["primary", "secondary", "view"]),
});
/** The one question a card is stopped on. */
export const TaskCardAsk = Schema.Struct({
  id: AskId,
  gate: Schema.Literals([...TASK_CARD_GATES, "question", "approve", "error"]),
  /** An agent's own wording. Null when the server asks; clients then word it from gate and cause. */
  question: Schema.NullOr(Line),
  /** Workspace-relative file for the proposed plan. */
  file: Schema.optionalKey(Text),
  /** Option id that grants the requested approval. */
  agree: Schema.optionalKey(short(64)),
  detail: Schema.optionalKey(Text),
  /** What went wrong, for the server's own "error" questions and after a solved conflict. */
  cause: Schema.optionalKey(
    Schema.Struct({
      kind: Schema.Literals([
        "noResult",
        "draftMissing",
        "quota",
        "mergeFailed",
        "shipFailed",
        "conflictResolved",
      ]),
      /** Member or agent it is about. */
      who: Schema.optionalKey(Line),
      /** Which numbered design is missing. */
      draft: Schema.optionalKey(PositiveInt),
    }),
  ),
  /** The command waiting for approval. */
  code: Schema.optionalKey(Text),
  options: Schema.Array(TaskCardAskOption).check(Schema.isMaxLength(12)),
  recommended: Schema.optionalKey(short(64)),
  /** Items QA did not test, shown under the question. */
  unverified: Schema.optionalKey(Schema.Array(Line)),
  /** Demo versions to choose from when gate is "pick". */
  demoVersions: Schema.optionalKey(Schema.Array(TaskCardDemoVersion)),
  askedAt: IsoDateTime,
});
export type TaskCardAsk = typeof TaskCardAsk.Type;
/** A design or version the user settled on. Choosing again adds another entry. */
export const TaskCardPick = Schema.Struct({
  question: Line,
  chosen: short(60),
  versionId: Schema.optionalKey(Schema.String),
  versions: Schema.Array(TaskCardDemoVersion),
  note: Schema.optionalKey(Text),
  at: IsoDateTime,
});

/** Why a card waits. Only `autoStart` ones may start by themselves. */
export const TaskCardWaiting = Schema.Struct({
  /** user is "when there is time", paused was stopped by the user, hold is a merge put off. */
  reason: Schema.Literals(["user", "paused", "hold", "time", "quota", "blocked", "queued"]),
  note: Schema.optionalKey(Line),
  until: Schema.optionalKey(IsoDateTime),
  gate: Schema.optionalKey(Schema.Literals(["merge", "ship"])),
  /** The user agreed to do it and only the start was put off. */
  autoStart: Schema.Boolean,
});
export type TaskCardWaiting = typeof TaskCardWaiting.Type;

export const TaskCardPriority = Schema.Literals(["high", "medium", "low"]);
export type TaskCardPriority = typeof TaskCardPriority.Type;
export const TaskCardIdea = Schema.Struct({
  priority: TaskCardPriority,
  priorityReason: Schema.optionalKey(Line),
  /** The user set the priority; agents leave it alone. */
  priorityPinned: Schema.Boolean,
  findings: Schema.Array(Line),
  mentionedAt: IsoDateTime,
});

export const TaskCardRole = Schema.Struct({
  /** Member name, such as `backend`. */
  name: Schema.String,
  providerInstanceId: Schema.optionalKey(ProviderInstanceId),
  driver: Schema.optionalKey(Schema.String),
  model: Schema.optionalKey(Schema.String),
  state: Schema.Literals(["running", "done", "failed", "stopped"]),
  notPicked: Schema.optionalKey(Schema.Literal(true)),
  brief: Schema.optionalKey(Schema.String),
  stepId: Schema.optionalKey(TaskCardStepId),
  threadId: Schema.optionalKey(ThreadId),
  taskId: Schema.optionalKey(Schema.String),
  /** The member's own to-do list, for example 3 of 4. */
  planDone: Schema.optionalKey(NonNegativeInt),
  planTotal: Schema.optionalKey(NonNegativeInt),
});
export type TaskCardRole = typeof TaskCardRole.Type;

/** Something the user settled with the Super Agent after the card was made. One sentence each. */
export const TaskCardDecision = Schema.Struct({
  /** Given by the server, such as "d3". Counts up within the card. */
  id: short(16),
  at: IsoDateTime,
  text: Line,
  /** Earlier ones this takes the place of: a change of mind, or several put into one. */
  replaces: Schema.optionalKey(Schema.Array(short(16))),
});
export type TaskCardDecision = typeof TaskCardDecision.Type;
/** What stands now, newest first. `earlier` holds what it took the place of, newest first. */
export function standingDecisions(all: readonly TaskCardDecision[] = []) {
  const byId = new Map(all.map((decision) => [decision.id, decision]));
  const replaced = new Set(all.flatMap((decision) => decision.replaces ?? []));
  const before = (decision: TaskCardDecision): TaskCardDecision[] =>
    [...(decision.replaces ?? [])].reverse().flatMap((id) => {
      const old = byId.get(id);
      return old ? [old, ...before(old)] : [];
    });
  return [...all]
    .reverse()
    .filter(({ id }) => !replaced.has(id))
    .map((decision) => ({ decision, earlier: before(decision) }));
}

/** What the list draws. Small enough to push on every change. */
export const TaskCardSummary = Schema.Struct({
  id: TaskCardId,
  /** Counts up per machine. Agents and users say "#12". */
  number: PositiveInt,
  revision: PositiveInt,
  projectId: Schema.NullOr(ProjectId),
  projectTitle: Schema.String,
  title: Line,
  kind: TaskCardKind,
  size: TaskCardSize,
  status: TaskCardStatus,
  activity: Schema.optionalKey(TaskCardActivity),
  /**
   * How it goes or how it ended, in an agent's or the user's words. Null when nobody wrote one;
   * clients then word it from `working`, `activity`, `waiting` and `pullRequest`.
   */
  statusLine: Schema.NullOr(Line),
  /**
   * Who is at work right now. The lead counts once it does a step itself or members run beside it,
   * so empty means it is still setting things up. Clients word the lead's name.
   */
  working: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      lead: Schema.optionalKey(Schema.Literal(true)),
      doing: Schema.optionalKey(Line),
    }),
  ),
  /** Started by the automatic start and nobody has taken a step yet. */
  autoStarted: Schema.optionalKey(Schema.Boolean),
  reworkCount: NonNegativeInt,
  ask: Schema.NullOr(TaskCardAsk),
  /** The details have a report to open. */
  hasReport: Schema.optionalKey(Schema.Literal(true)),
  waiting: Schema.NullOr(TaskCardWaiting),
  /** Counts up whenever the steps are drawn up again, or the description of a draft changes. */
  planVersion: PositiveInt,
  /** Made by the server from what the lead did; the lead has not set size and steps yet. */
  provisional: Schema.Boolean,
  /** Where this card will still stop for the user. */
  asksAt: Schema.Array(TaskCardGate),
  /** Phases count as one. Dropped steps do not count. */
  stepsDone: NonNegativeInt,
  stepsTotal: NonNegativeInt,
  /** One per counted step, in order. asking is the step the user has to answer. */
  stepMarks: Schema.Array(Schema.Literals(["todo", "doing", "asking", "failed", "done"])),
  pullRequest: Schema.NullOr(TaskCardPullRequest),
  pullRequestCount: NonNegativeInt,
  leadThreadId: Schema.NullOr(ThreadId),
  /** The Super Agent hears about this card. */
  followed: Schema.Boolean,
  origin: Schema.Literals(["superAgent", "lead"]),
  idea: Schema.NullOr(TaskCardIdea),
  /** The user's own words that started it. */
  quote: Schema.optionalKey(Text),
  unread: Schema.Boolean,
  /** Finished and moved out of the list by the user or after its grace period. */
  settledAt: Schema.NullOr(IsoDateTime),
  startedAt: Schema.NullOr(IsoDateTime),
  finishedAt: Schema.NullOr(IsoDateTime),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type TaskCardSummary = typeof TaskCardSummary.Type;

export const TaskCardReport = Schema.Struct({
  outcome: Text,
  done: Text,
  verified: Text,
  deviations: Schema.optionalKey(Text),
  risks: Schema.optionalKey(Text),
  /** What the user still has to decide. */
  openQuestions: Schema.optionalKey(Text),
  projectState: Schema.optionalKey(Text),
});
export type TaskCardReport = typeof TaskCardReport.Type;
export const TaskCardQa = Schema.Struct({
  verdict: Schema.Literals(["passed", "failed", "needsUser"]),
  /** Items nobody tested. */
  unverified: Schema.Array(Line),
  reportPath: Schema.optionalKey(Schema.String),
  /** Checked by the lead itself instead of a QA member. Small cards only. */
  selfChecked: Schema.Boolean,
  /** Commit IDs from the QA report, including each tested layer. */
  commits: Schema.Array(TrimmedNonEmptyString),
  planVersion: PositiveInt,
  at: IsoDateTime,
});
export type TaskCardQa = typeof TaskCardQa.Type;
/** Something the user said may happen without asking again. */
export const TaskCardGrant = Schema.Struct({
  gate: TaskCardGate,
  /** once covers the commits of that moment, standing holds until revoked or the card grows. */
  scope: Schema.Literals(["once", "standing"]),
  quote: Text,
  at: IsoDateTime,
});
export type TaskCardGrant = typeof TaskCardGrant.Type;
export const TaskCardChange = Schema.Struct({
  at: IsoDateTime,
  /** The user's words, or null when the lead changed the plan on its own. */
  quote: Schema.NullOr(Text),
  removed: Schema.Array(Line),
  added: Schema.Array(Line),
});
export type TaskCardChange = typeof TaskCardChange.Type;

export const TaskCard = Schema.Struct({
  ...TaskCardSummary.fields,
  description: Text,
  steps: Schema.Array(TaskCardStep),
  /**
   * Cards without steps: the gates they will meet and whether each one asks. Unless the opener said
   * otherwise: merge for code, plan before it when large, none for documents and research.
   */
  gates: Schema.Array(
    Schema.Struct({ gate: TaskCardGate, ask: Schema.Boolean, pinned: Schema.Boolean }),
  ),
  changes: Schema.Array(TaskCardChange),
  /** In the order they were made, with the ones that were replaced. */
  decisions: Schema.optionalKey(Schema.Array(TaskCardDecision)),
  qa: Schema.NullOr(TaskCardQa),
  report: Schema.NullOr(TaskCardReport),
  picks: Schema.Array(TaskCardPick),
  grants: Schema.Array(TaskCardGrant),
  roles: Schema.Array(TaskCardRole),
  lead: Schema.NullOr(
    Schema.Struct({
      providerInstanceId: Schema.optionalKey(ProviderInstanceId),
      driver: Schema.optionalKey(Schema.String),
      model: Schema.optionalKey(Schema.String),
      running: Schema.Boolean,
    }),
  ),
  pullRequests: Schema.Array(TaskCardPullRequest),
  /** A message to the lead that could not be delivered. */
  undelivered: Schema.optionalKey(Line),
  /** Commits or pull requests appeared while no step was ticked. */
  unrecorded: Schema.optionalKey(Line),
  /** The user's last action can still be taken back until then. */
  undoableUntil: Schema.optionalKey(IsoDateTime),
});
export type TaskCard = typeof TaskCard.Type;

/** A thread's own answer to "make a card for this?". */
export const TaskCardThreadState = Schema.Struct({
  threadId: ThreadId,
  cardIds: Schema.Array(TaskCardId),
  /** asking shows "make a card for this?" in the thread. No card exists yet. */
  choice: Schema.Literals(["undecided", "asking", "declined", "carded"]),
});
export type TaskCardThreadState = typeof TaskCardThreadState.Type;

export const TaskCardEvent = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("snapshot"),
    cards: Schema.Array(TaskCardSummary),
    /** Threads that are asking or said no. Others follow from their cards. */
    threads: Schema.Array(TaskCardThreadState),
    /** Older settled cards that the snapshot left out. */
    settledBefore: Schema.NullOr(IsoDateTime),
  }),
  Schema.Struct({ kind: Schema.Literal("changed"), cards: Schema.Array(TaskCardSummary) }),
  Schema.Struct({ kind: Schema.Literal("removed"), ids: Schema.Array(TaskCardId) }),
  Schema.Struct({ kind: Schema.Literal("thread"), thread: TaskCardThreadState }),
]);
export type TaskCardEvent = typeof TaskCardEvent.Type;

const matrixRow = Schema.Struct({
  small: Schema.NullOr(Schema.Boolean),
  medium: Schema.NullOr(Schema.Boolean),
  large: Schema.NullOr(Schema.Boolean),
});
/** True asks first, false goes on, null means tasks of that size have no such step. */
export const TaskCardGateMatrix = Schema.Struct({
  dispatch: matrixRow,
  plan: matrixRow,
  pick: matrixRow,
  check: matrixRow,
  conflict: matrixRow,
  merge: matrixRow,
  ship: matrixRow,
});
export type TaskCardGateMatrix = typeof TaskCardGateMatrix.Type;

const DEFAULT_TASK_CARD_GATES: TaskCardGateMatrix = {
  dispatch: { small: false, medium: false, large: true },
  plan: { small: null, medium: false, large: true },
  pick: { small: null, medium: true, large: true },
  check: { small: false, medium: false, large: false },
  conflict: { small: false, medium: true, large: true },
  merge: { small: false, medium: true, large: true },
  ship: { small: true, medium: true, large: true },
};

const GateCell = Schema.Struct({ gate: TaskCardGate, size: TaskCardSize, ask: Schema.Boolean });
export const TaskCardSettings = Schema.Struct({
  gates: TaskCardGateMatrix,
  /** Only the cells that differ from `gates`. */
  projects: Schema.Array(Schema.Struct({ projectId: ProjectId, cells: Schema.Array(GateCell) })),
  /** What happens when the user goes straight to a project's lead. */
  directCards: Schema.Literals(["auto", "ask"]),
  retries: Schema.Literals([0, 1, 2]),
});
export type TaskCardSettings = typeof TaskCardSettings.Type;
export const DEFAULT_TASK_CARD_SETTINGS: TaskCardSettings = {
  gates: DEFAULT_TASK_CARD_GATES,
  projects: [],
  directCards: "auto",
  retries: 1,
};
export const TaskCardSettingsPatch = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("gate"),
    /** Null changes every project's default. */
    projectId: Schema.NullOr(ProjectId),
    ...GateCell.fields,
  }),
  Schema.Struct({ kind: Schema.Literal("resetProject"), projectId: ProjectId }),
  Schema.Struct({
    kind: Schema.Literal("directCards"),
    directCards: TaskCardSettings.fields.directCards,
  }),
  Schema.Struct({ kind: Schema.Literal("retries"), retries: TaskCardSettings.fields.retries }),
]);
export type TaskCardSettingsPatch = typeof TaskCardSettingsPatch.Type;

const PerKind = Schema.Struct({
  bug: NonNegativeInt,
  improve: NonNegativeInt,
  feature: NonNegativeInt,
  doc: NonNegativeInt,
  research: NonNegativeInt,
});
const StatsShare = Schema.Struct({
  name: Schema.String,
  driver: Schema.optionalKey(Schema.String),
  assigned: NonNegativeInt,
  threads: NonNegativeInt,
  reworked: NonNegativeInt,
});
/**
 * One machine's share, in a form that adds up across machines. Peaks, hours away and hours by time
 * of day need everyone's spans together, so the client works those out.
 */
export const TaskCardStats = Schema.Struct({
  days: Schema.Literals([7, 30]),
  computedAt: IsoDateTime,
  /** Oldest first, today last. Dates are the viewer's local days. */
  finished: Schema.Array(Schema.Struct({ date: Schema.String, counts: PerKind })),
  finishedBefore: NonNegativeInt,
  /** Buttons pressed and sentences said on the cards that finished. */
  touches: NonNegativeInt,
  /** "host/repository#number", so a pull request seen by two machines counts once. */
  mergedPullRequests: Schema.Array(Schema.String),
  /** When an agent was working: start and end in minutes since 1970. */
  agentSpans: Schema.Array(Schema.Tuple([NonNegativeInt, NonNegativeInt])),
  /** When the user said something, in minutes since 1970. */
  messages: Schema.Array(NonNegativeInt),
  roles: Schema.Array(StatsShare),
  models: Schema.Array(StatsShare),
  /** Every day since the first one, for the calendar. */
  trail: Schema.Array(
    Schema.Struct({
      date: Schema.String,
      messages: NonNegativeInt,
      assigned: NonNegativeInt,
      agentMinutes: NonNegativeInt,
    }),
  ),
});
export type TaskCardStats = typeof TaskCardStats.Type;

const RecordCard = Schema.Struct({
  ...TaskCardRef.fields,
  number: PositiveInt,
  /** Shown until the live card arrives, or when its machine cannot be reached. */
  title: Line,
  kind: TaskCardKind,
  size: TaskCardSize,
});
export type TaskCardRecordCard = typeof RecordCard.Type;
/**
 * A task card's place in a conversation. The row keeps what was said at that moment; status, steps
 * and buttons come from the live card.
 */
export const TaskCardRecord = Schema.Struct({
  recordId: Id,
  threadId: ThreadId,
  revision: NonNegativeInt,
  deliveryError: Schema.optionalKey(Schema.Literals(["withdraw", "choose"])),
  body: Schema.Union([
    /** One or more cards, drafts and ideas alike. */
    Schema.Struct({
      kind: Schema.Literal("cards"),
      cards: Schema.Array(RecordCard),
      /** A new row after dispatch by button or by an explicit reply. */
      sent: Schema.optionalKey(Schema.Literals(["click", "reply"])),
      planVersion: Schema.optionalKey(PositiveInt),
    }),
    /** What the lead did to its card's steps, in its own thread. */
    Schema.Struct({
      kind: Schema.Literal("steps"),
      card: RecordCard,
      /** Steps written for the first time. */
      written: Schema.optionalKey(PositiveInt),
      /** `label` is the number on screen at that moment, such as 2 or 1.3. */
      finished: Schema.Array(
        Schema.Struct({ label: short(8), title: Line, note: Schema.optionalKey(Text) }),
      ),
      removed: NonNegativeInt,
      added: NonNegativeInt,
    }),
    /** Several small confirmations answered together, numbered from 1 in this order for good. */
    Schema.Struct({ kind: Schema.Literal("confirmMany"), cards: Schema.Array(RecordCard) }),
    Schema.Struct({
      kind: Schema.Literal("choose"),
      question: Line,
      tell: Schema.optionalKey(Text),
      messageIds: Schema.optionalKey(Schema.Array(MessageId)),
      cards: Schema.Array(RecordCard),
      allowNew: Schema.Boolean,
      picked: Schema.NullOr(Schema.Union([TaskCardId, Schema.Literal("new")])),
    }),
    Schema.Struct({
      kind: Schema.Literal("forward"),
      card: RecordCard,
      text: Text,
      state: Schema.Literals(["sent", "withdrawn", "undelivered"]),
    }),
    /** The question an agent put to the user itself instead of asking them. */
    Schema.Struct({
      kind: Schema.Literal("answered"),
      card: RecordCard,
      question: Line,
      answer: Line,
    }),
    /** "Make a card for this?" in a lead's own thread. */
    Schema.Struct({
      kind: Schema.Literal("wantCard"),
      state: Schema.Literals(["asking", "declined", "carded"]),
      card: Schema.optionalKey(RecordCard),
    }),
    /** The Super Agent went on from another machine. */
    Schema.Struct({ kind: Schema.Literal("hostMoved"), from: Schema.String, to: Schema.String }),
    /** A line written into the Super Agent's own memory. */
    Schema.Struct({
      kind: Schema.Literal("remembered"),
      changeId: Id,
      text: Line,
      undone: Schema.Boolean,
    }),
  ]),
});
export type TaskCardRecord = typeof TaskCardRecord.Type;

/** Plain text of a row, for search, copying and agents reading the thread. */
export function taskCardRecordText({ body }: TaskCardRecord): string {
  const line = (card: TaskCardRecordCard) => `#${card.number} ${card.title}`;
  switch (body.kind) {
    case "cards":
    case "confirmMany":
      return body.cards.map(line).join("\n");
    case "choose":
      return [body.question, ...body.cards.map(line)].join("\n");
    case "steps":
      return [
        line(body.card),
        ...body.finished.map(({ label, title, note }) =>
          note ? `${label} ${title}: ${note}` : `${label} ${title}`,
        ),
      ].join("\n");
    case "forward":
      return `${line(body.card)}\n${body.text}`;
    case "answered":
      return `${line(body.card)}\n${body.question} ${body.answer}`;
    case "wantCard":
      return body.card ? line(body.card) : "";
    case "hostMoved":
      return `${body.from} → ${body.to}`;
    case "remembered":
      return body.text;
  }
}

export class TaskCardError extends Schema.TaggedError<TaskCardError>()("TaskCardError", {
  code: Schema.Literals([
    "not_found",
    "conflict",
    "invalid_action",
    "needs_answer",
    "undelivered",
    "forbidden",
    "unreachable",
    "unavailable",
    "failed",
  ]),
  /** For agents and logs. Clients word the message from `code`. */
  detail: Schema.String,
}) {
  override get message() {
    return this.detail;
  }
}

/** `expectedRevision` makes a button drawn before a plan change fail instead of acting on it. */
const Change = {
  id: TaskCardId,
  expectedRevision: PositiveInt,
  clientRequestId: Id,
} as const;
const Ref = Schema.Struct({ id: TaskCardId });

const draftStep = {
  /** Keep a step by passing its id. New steps have none. */
  id: Schema.optionalKey(TaskCardStepId),
  title: Line,
  gate: Schema.optionalKey(TaskCardStepGate),
} as const;
/** Raised by agents, never by clients. */
export const TaskCardDraftStep = Schema.Struct({
  ...draftStep,
  children: Schema.optionalKey(Schema.Array(Schema.Struct(draftStep))),
});
export type TaskCardDraftStep = typeof TaskCardDraftStep.Type;

export const TASK_CARD_METHODS = {
  vibebossTaskCardsSubscribe: "vibeboss.taskCards.subscribe",
  vibebossTaskCardsGet: "vibeboss.taskCards.get",
  vibebossTaskCardsFinished: "vibeboss.taskCards.finished",
  vibebossTaskCardsThread: "vibeboss.taskCards.thread",
  vibebossTaskCardsStats: "vibeboss.taskCards.stats",
  vibebossTaskCardsSettings: "vibeboss.taskCards.settings",
  vibebossTaskCardsSaveSettings: "vibeboss.taskCards.saveSettings",
  vibebossTaskCardsDispatch: "vibeboss.taskCards.dispatch",
  vibebossTaskCardsAnswer: "vibeboss.taskCards.answer",
  vibebossTaskCardsComment: "vibeboss.taskCards.comment",
  vibebossTaskCardsRework: "vibeboss.taskCards.rework",
  vibebossTaskCardsMove: "vibeboss.taskCards.move",
  vibebossTaskCardsSettle: "vibeboss.taskCards.settle",
  vibebossTaskCardsSetAsk: "vibeboss.taskCards.setAsk",
  vibebossTaskCardsPullRequest: "vibeboss.taskCards.pullRequest",
  vibebossTaskCardsFollow: "vibeboss.taskCards.follow",
  vibebossTaskCardsMarkRead: "vibeboss.taskCards.markRead",
  vibebossTaskCardsThreadChoice: "vibeboss.taskCards.threadChoice",
  vibebossTaskCardsSaveIdea: "vibeboss.taskCards.saveIdea",
  vibebossTaskCardsRemoveIdea: "vibeboss.taskCards.removeIdea",
  vibebossTaskCardsRestoreIdea: "vibeboss.taskCards.restoreIdea",
  vibebossTaskCardsUndo: "vibeboss.taskCards.undo",
  vibebossTaskCardsActOnRecord: "vibeboss.taskCards.actOnRecord",
} as const;

export const TaskCardFinished = Schema.Struct({
  month: Schema.NullOr(TaskCardMonth),
  /** Newest first. Months without any are left out. */
  months: Schema.Array(Schema.Struct({ month: TaskCardMonth, count: PositiveInt })),
  /** The month's cards by `finishedAt`, newest first. */
  cards: Schema.Array(TaskCardSummary),
});
export type TaskCardFinished = typeof TaskCardFinished.Type;

const Failure = Schema.Union([TaskCardError, EnvironmentAuthorizationError]);
const card = { success: TaskCard, error: Failure };
const Empty = Schema.Struct({});
export const taskCardRpcs = [
  Rpc.make(TASK_CARD_METHODS.vibebossTaskCardsSubscribe, {
    payload: Empty,
    success: TaskCardEvent,
    error: Failure,
    stream: true,
  }),
  Rpc.make(TASK_CARD_METHODS.vibebossTaskCardsGet, { payload: Ref, ...card }),
  /** Everything this machine finished, one month at a time. A card in rework is left out until it is done again. */
  Rpc.make(TASK_CARD_METHODS.vibebossTaskCardsFinished, {
    payload: Schema.Struct({
      /** Left out: the latest month that has any. */
      month: Schema.optionalKey(TaskCardMonth),
      utcOffsetMinutes: Schema.Int,
    }),
    success: TaskCardFinished,
    error: Failure,
  }),
  Rpc.make(TASK_CARD_METHODS.vibebossTaskCardsThread, {
    payload: Schema.Struct({ threadId: ThreadId }),
    success: TaskCardThreadState,
    error: Failure,
  }),
  Rpc.make(TASK_CARD_METHODS.vibebossTaskCardsStats, {
    payload: Schema.Struct({
      days: TaskCardStats.fields.days,
      /** Minutes east of UTC, so days break at the viewer's midnight. */
      utcOffsetMinutes: Schema.Int,
    }),
    success: TaskCardStats,
    error: Failure,
  }),
  Rpc.make(TASK_CARD_METHODS.vibebossTaskCardsSettings, {
    payload: Empty,
    success: TaskCardSettings,
    error: Failure,
  }),
  Rpc.make(TASK_CARD_METHODS.vibebossTaskCardsSaveSettings, {
    payload: TaskCardSettingsPatch,
    success: TaskCardSettings,
    error: Failure,
  }),
  /** Sends a draft to its project, or turns an idea into a task and sends it. */
  Rpc.make(TASK_CARD_METHODS.vibebossTaskCardsDispatch, {
    payload: Schema.Struct(Change),
    ...card,
  }),
  Rpc.make(TASK_CARD_METHODS.vibebossTaskCardsAnswer, {
    payload: Schema.Struct({
      ...Change,
      askId: AskId,
      optionId: Schema.optionalKey(short(64)),
      /** The design picked when the question offers some. */
      versionId: Schema.optionalKey(Schema.String),
      text: Schema.optionalKey(Text),
    }),
    ...card,
  }),
  Rpc.make(TASK_CARD_METHODS.vibebossTaskCardsComment, {
    payload: Schema.Struct({ ...Change, text: Text }),
    ...card,
  }),
  Rpc.make(TASK_CARD_METHODS.vibebossTaskCardsRework, {
    payload: Schema.Struct({ ...Change, text: Text }),
    ...card,
  }),
  Rpc.make(TASK_CARD_METHODS.vibebossTaskCardsMove, {
    payload: Schema.Struct({
      ...Change,
      /** later waits, start and resume go on, recall takes a dispatched card back, drop ends it. */
      to: Schema.Literals(["later", "start", "resume", "recall", "drop", "restore"]),
      reason: Schema.optionalKey(Line),
    }),
    ...card,
  }),
  Rpc.make(TASK_CARD_METHODS.vibebossTaskCardsSettle, {
    payload: Schema.Struct({
      ids: Schema.Array(TaskCardId).check(Schema.isMinLength(1), Schema.isMaxLength(200)),
      settled: Schema.Boolean,
    }),
    success: Schema.Array(TaskCardSummary),
    error: Failure,
  }),
  Rpc.make(TASK_CARD_METHODS.vibebossTaskCardsSetAsk, {
    payload: Schema.Struct({
      ...Change,
      target: Schema.Union([
        Schema.Struct({ stepId: TaskCardStepId }),
        Schema.Struct({ gate: TaskCardGate }),
      ]),
      ask: Schema.Boolean,
    }),
    ...card,
  }),
  Rpc.make(TASK_CARD_METHODS.vibebossTaskCardsPullRequest, {
    payload: Schema.Struct({
      ...Change,
      pullRequest: ThreadPullRequestKey,
      action: TaskCardPrAction,
      /** Merging another commit than the one on screen asks again. */
      expectedHeadSha: Schema.optionalKey(Schema.String),
    }),
    ...card,
  }),
  Rpc.make(TASK_CARD_METHODS.vibebossTaskCardsFollow, {
    payload: Schema.Struct({ ...Change, followed: Schema.Boolean }),
    ...card,
  }),
  Rpc.make(TASK_CARD_METHODS.vibebossTaskCardsMarkRead, {
    payload: Ref,
    success: TaskCardSummary,
    error: Failure,
  }),
  Rpc.make(TASK_CARD_METHODS.vibebossTaskCardsThreadChoice, {
    payload: Schema.Struct({ threadId: ThreadId, create: Schema.Boolean }),
    success: TaskCardThreadState,
    error: Failure,
  }),
  Rpc.make(TASK_CARD_METHODS.vibebossTaskCardsSaveIdea, {
    payload: Schema.Struct({
      ...Change,
      projectId: Schema.optionalKey(Schema.NullOr(ProjectId)),
      size: Schema.optionalKey(TaskCardSize),
      kind: Schema.optionalKey(TaskCardKind),
      priority: Schema.optionalKey(TaskCardPriority),
      title: Schema.optionalKey(Line),
    }),
    ...card,
  }),
  Rpc.make(TASK_CARD_METHODS.vibebossTaskCardsRemoveIdea, {
    payload: Schema.Struct(Change),
    ...card,
  }),
  /** `expectedRevision` is the one the removal returned, so it only takes back that removal. */
  Rpc.make(TASK_CARD_METHODS.vibebossTaskCardsRestoreIdea, {
    payload: Schema.Struct(Change),
    ...card,
  }),
  /** Takes back the user's last move or rework while `undoableUntil` has not passed. */
  Rpc.make(TASK_CARD_METHODS.vibebossTaskCardsUndo, { payload: Schema.Struct(Change), ...card }),
  Rpc.make(TASK_CARD_METHODS.vibebossTaskCardsActOnRecord, {
    payload: Schema.Struct({
      threadId: ThreadId,
      recordId: Id,
      clientRequestId: Id,
      action: Schema.Union([
        /** Append a single row containing successful dispatches in the original order. */
        Schema.Struct({ kind: Schema.Literal("sent"), cards: Schema.Array(TaskCardRef) }),
        /** Answers "which one do you mean?". Null means it is a new one. */
        Schema.Struct({ kind: Schema.Literal("choose"), card: Schema.NullOr(TaskCardRef) }),
        /** Takes back a sentence passed on to a card, sends it again, or passes it to another one. */
        Schema.Struct({ kind: Schema.Literal("withdraw") }),
        Schema.Struct({ kind: Schema.Literal("resend") }),
        Schema.Struct({ kind: Schema.Literal("move"), card: TaskCardRef }),
      ]),
    }),
    success: TaskCardRecord,
    error: Failure,
  }),
] as const;

/** `quote` is copied word for word from one of the user's messages; the server looks it up. */
const Allow = Schema.Struct({
  gate: TaskCardGate,
  quote: Text,
  /** "Merge when it is done" stands. "Merge it now" covers the commits of this moment. */
  standing: Schema.Boolean,
});
const CardRef = Schema.Union([PositiveInt, TaskCardId]);
export const TaskCardOpenInput = Schema.Struct({
  /** Select the card's computer. Only the current Super Agent can address a peer. */
  environmentId: Schema.optionalKey(EnvironmentId),
  project: Schema.optionalKey(short(200)),
  title: Line,
  description: Text,
  kind: TaskCardKind,
  size: TaskCardSize,
  /** Keep it as an idea instead of sending it out. */
  idea: Schema.optionalKey(Schema.Boolean),
  priority: Schema.optionalKey(TaskCardPriority),
  priorityReason: Schema.optionalKey(Line),
  findings: Schema.optionalKey(Schema.Array(Line).check(Schema.isMaxLength(10))),
  /** Raised when the request is not clear enough to send without a look. */
  confirmFirst: Schema.optionalKey(Schema.Boolean),
  /** Steps this task will come to, such as pick for new screens or ship for a website. */
  gates: Schema.optionalKey(Schema.Array(TaskCardStepGate)),
  /** What the user already agreed to beforehand. */
  allow: Schema.optionalKey(Schema.Array(Allow)),
  /** The similar cards from the last reply were looked at and this is another task. */
  notSameAs: Schema.optionalKey(Schema.Array(CardRef)),
  clientRequestId: Schema.optionalKey(Id),
});
export type TaskCardOpenInput = typeof TaskCardOpenInput.Type;
export const TaskCardUpdateInput = Schema.Struct({
  /** Select the card's computer. Only the current Super Agent can address a peer. */
  environmentId: Schema.optionalKey(EnvironmentId),
  /** Number such as 12, or the id for a card on the other machine. Leads may leave it out while their thread has one open card. */
  card: Schema.optionalKey(CardRef),
  /** From the last read or update. Required with steps or size. */
  expectedRevision: Schema.optionalKey(PositiveInt),
  title: Schema.optionalKey(Line),
  description: Schema.optionalKey(Text),
  kind: Schema.optionalKey(TaskCardKind),
  size: Schema.optionalKey(TaskCardSize),
  /** The whole remaining plan. Finished steps stay; steps left out are crossed off. */
  steps: Schema.optionalKey(Schema.Array(TaskCardDraftStep).check(Schema.isMaxLength(30))),
  cutReason: Schema.optionalKey(Line),
  start: Schema.optionalKey(Schema.Array(TaskCardStepId)),
  finish: Schema.optionalKey(
    Schema.Array(Schema.Struct({ step: TaskCardStepId, note: Schema.optionalKey(Text) })),
  ),
  /** Answers "there are changes but nothing is ticked": still working, waiting, or not this card. */
  progress: Schema.optionalKey(
    Schema.Struct({ state: Schema.Literals(["working", "waiting", "notThisCard"]), note: Line }),
  ),
  ask: Schema.optionalKey(
    Schema.Struct({
      question: Line,
      detail: Schema.optionalKey(Text),
      options: Schema.optionalKey(Schema.Array(short(40)).check(Schema.isMaxLength(8))),
      recommended: Schema.optionalKey(short(40)),
      /** Exact label of the option that means approval. */
      agree: Schema.optionalKey(short(40)),
      file: Schema.optionalKey(Text),
      at: Schema.optionalKey(IsoDateTime),
      gate: Schema.optionalKey(TaskCardStepGate),
    }),
  ),
  /** Without a quote it counts as the Super Agent's own answer, which cannot merge or ship. */
  answer: Schema.optionalKey(
    Schema.Struct({
      askId: AskId,
      text: Line,
      quote: Schema.optionalKey(Text),
      option: Schema.optionalKey(short(64)),
      versionId: Schema.optionalKey(Id),
    }),
  ),
  /** A sentence from the user for the card's lead. */
  tell: Schema.optionalKey(Text),
  /** What the user settled. Only the Super Agent writes these, also on a finished card. */
  decided: Schema.optionalKey(
    Schema.Array(Schema.Struct({ text: Line, replaces: TaskCardDecision.fields.replaces })),
  ),
  /** Invalidate previous QA when the user asks for changes. */
  rework: Schema.optionalKey(Schema.Literal(true)),
  qa: Schema.optionalKey(
    Schema.Struct({
      /** Plan version at QA assignment, including when rechecking the same commit. */
      planVersion: TaskCardQa.fields.planVersion,
      verdict: TaskCardQa.fields.verdict,
      commits: Schema.optionalKey(TaskCardQa.fields.commits),
      unverified: Schema.optionalKey(Schema.Array(Line)),
      reportPath: Schema.optionalKey(Schema.String),
      selfChecked: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  report: Schema.optionalKey(TaskCardReport),
  state: Schema.optionalKey(Schema.Literals(["waiting", "error", "running", "dropped", "done"])),
  reason: Schema.optionalKey(Line),
  allow: Schema.optionalKey(Schema.Array(Allow)),
  revoke: Schema.optionalKey(Schema.Array(TaskCardGate)),
  follow: Schema.optionalKey(Schema.Boolean),
  send: Schema.optionalKey(Schema.Literal(true)),
  priority: Schema.optionalKey(TaskCardPriority),
  priorityReason: Schema.optionalKey(Line),
  findings: Schema.optionalKey(Schema.Array(Line).check(Schema.isMaxLength(10))),
  clientRequestId: Schema.optionalKey(Id),
});
export type TaskCardUpdateInput = typeof TaskCardUpdateInput.Type;
export const TaskCardReadInput = Schema.Struct({
  /** Select the card's computer. Only the current Super Agent can address a peer. */
  environmentId: Schema.optionalKey(EnvironmentId),
  card: Schema.optionalKey(CardRef),
  query: Schema.optionalKey(short(200)),
  /** Cards finished in this month, by the clock of the machine that holds them. */
  month: Schema.optionalKey(TaskCardMonth),
  status: Schema.optionalKey(Schema.Literals(["open", "needsUser", "ideas", "done", "all"])),
  /** Draw these in the conversation: as cards, as one list to confirm, or to ask which one is meant. */
  show: Schema.optionalKey(Schema.Literals(["cards", "confirmMany", "choose"])),
  cards: Schema.optionalKey(Schema.Array(CardRef).check(Schema.isMaxLength(8))),
  /** With "choose": the user's sentence, sent on to whichever card they pick. */
  tell: Schema.optionalKey(Text),
});
export type TaskCardReadInput = typeof TaskCardReadInput.Type;

export const TaskCardToolResult = Schema.Struct({
  cards: Schema.Array(
    Schema.Struct({
      ...TaskCard.fields,
      askId: Schema.optionalKey(Schema.NullOr(Schema.String)),
      environmentId: Schema.optionalKey(EnvironmentId),
    }),
  ),
  similar: Schema.optionalKey(Schema.Boolean),
  summaries: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        environmentId: EnvironmentId,
        label: Schema.String,
        id: TaskCardId,
        number: PositiveInt,
        projectTitle: Schema.String,
        title: Line,
        status: TaskCardStatus,
        statusLine: Schema.optionalKey(Schema.NullOr(Line)),
        finishedAt: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
        updatedAt: IsoDateTime,
        receivedAt: IsoDateTime,
      }),
    ),
  ),
  notice: Schema.optionalKey(Schema.String),
  clientRequestId: Schema.optionalKey(Id),
});
export type TaskCardToolResult = typeof TaskCardToolResult.Type;

/** Where a sentence of the user's came from, kept with the card. */
export const TaskCardUserMessageRef = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  messageId: MessageId,
  runId: Schema.optionalKey(RunId),
});
