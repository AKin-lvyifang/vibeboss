import {
  TASK_CARD_GATES,
  type TaskCard,
  type TaskCardAnswer,
  type TaskCardAsk,
  type TaskCardDemoVersion,
  type TaskCardError,
  type TaskCardGate,
  type TaskCardKind,
  type TaskCardPrAction,
  type TaskCardPullRequest,
  type TaskCardSize,
  type TaskCardSummary,
} from "@t3tools/contracts/vibebossTaskCards";
import { type M, mSource, msg, type Msg, part, plural } from "gt-i18n";

import {
  isHeldShip,
  type TaskCardPromptButton,
  type TaskCardState,
  type TaskCardStepMark,
} from "./vibebossTaskCards.ts";

const STATE_LABELS: Readonly<Record<TaskCardState, string | Msg>> = {
  idea: msg({ context: "task card status" })`Idea`,
  draft: msg({ context: "task card status" })`Not started`,
  running: msg({ context: "task card status" })`In progress`,
  reworking: msg({ context: "task card status" })`Reworking`,
  resolving: msg({ context: "task card status" })`Resolving conflicts`,
  merging: msg({ context: "task card status" })`Merging`,
  confirm: msg({ context: "task card status" })`Needs answer`,
  approve: msg({ context: "task card status" })`Needs approval`,
  error: msg({ context: "task card status" })`Problem`,
  conflict: msg({ context: "task card status" })`Conflict`,
  check: msg({ context: "task card status" })`Needs review`,
  waiting: msg({ context: "task card status" })`Waiting`,
  done: msg({ context: "task card status" })`Done`,
  dropped: msg({ context: "task card status" })`Dropped`,
};
export const taskCardStateLabel = (state: TaskCardState, resolve: M = mSource): string =>
  resolve(STATE_LABELS[state]);

const KIND_LABELS: Readonly<Record<TaskCardKind, string | Msg>> = {
  bug: msg({ context: "kind of task" })`Bug`,
  improve: msg({ context: "kind of task" })`Improvement`,
  feature: msg({ context: "kind of task" })`Feature`,
  doc: msg({ context: "kind of task" })`Document`,
  research: msg({ context: "kind of task" })`Research`,
};
export const taskCardKindLabel = (kind: TaskCardKind, resolve: M = mSource): string =>
  resolve(KIND_LABELS[kind]);

const SIZE_LABELS: Readonly<Record<TaskCardSize, string | Msg>> = {
  small: msg({ context: "size of a task" })`Small`,
  medium: msg({ context: "size of a task" })`Medium`,
  large: msg({ context: "size of a task" })`Large`,
};
export const taskCardSizeLabel = (size: TaskCardSize, resolve: M = mSource): string =>
  resolve(SIZE_LABELS[size]);

const MARK_LABELS: Readonly<Record<TaskCardStepMark, string | Msg>> = {
  none: msg({ context: "state of a step" })`Not started`,
  now: msg({ context: "state of a step" })`In progress`,
  waiting: msg({ context: "state of a step" })`Needs answer`,
  done: msg({ context: "state of a step" })`Done`,
  failed: msg({ context: "state of a step" })`Failed`,
  cut: msg({ context: "state of a step" })`Dropped`,
};
export const taskCardStepMarkLabel = (mark: TaskCardStepMark, resolve: M = mSource): string =>
  resolve(MARK_LABELS[mark]);

const GATE_LABELS: Readonly<Record<TaskCardGate, string | Msg>> = {
  dispatch: msg({ context: "a point where a task asks the user" })`start`,
  plan: msg({ context: "a point where a task asks the user" })`plan`,
  pick: msg({ context: "a point where a task asks the user" })`design`,
  check: msg({ context: "a point where a task asks the user" })`review`,
  conflict: msg({ context: "a point where a task asks the user" })`conflicts`,
  merge: msg({ context: "a point where a task asks the user" })`merge`,
  ship: msg({ context: "a point where a task asks the user" })`go live`,
};
export const taskCardGateLabel = (gate: TaskCardGate, resolve: M = mSource): string =>
  resolve(GATE_LABELS[gate]);

const PULL_REQUEST_LABELS: Readonly<Record<TaskCardPullRequest["state"], string | Msg>> = {
  open: msg({ context: "pull request status" })`Ready to merge`,
  draft: msg({ context: "pull request status" })`Draft`,
  closed: msg({ context: "pull request status" })`Closed`,
  merged: msg({ context: "pull request status" })`Merged`,
  conflict: msg({ context: "pull request status" })`Conflict`,
  resolving: msg({ context: "pull request status" })`Resolving conflicts`,
  merging: msg({ context: "pull request status" })`Merging`,
  checksFailed: msg({ context: "pull request status" })`Checks failed`,
};
export const taskCardPullRequestLabel = (
  state: TaskCardPullRequest["state"],
  resolve: M = mSource,
): string => resolve(PULL_REQUEST_LABELS[state]);

const PULL_REQUEST_ACTION_LABELS: Readonly<
  Record<Exclude<TaskCardPrAction, "hold">, string | Msg>
> = {
  resolve: msg("Resolve conflicts"),
  fix: msg({ context: "repair failed checks of a pull request" })`Fix`,
  ready: msg("Mark as ready"),
  merge: msg("Merge"),
};
export const taskCardPullRequestActionLabel = (
  action: Exclude<TaskCardPrAction, "hold">,
  resolve: M = mSource,
): string => resolve(PULL_REQUEST_ACTION_LABELS[action]);

const files = (count: number, resolve: M) =>
  resolve(msg`${plural({ count }, { one: "1 file", other: part`${{ count }} files` })}`);

/** What the pull request row adds after its status. */
export function taskCardPullRequestFact(
  pullRequest: TaskCardPullRequest,
  resolve: M = mSource,
): { readonly passed: boolean; readonly text: string } | null {
  const { checks, conflictFiles, state } = pullRequest;
  if (state === "conflict") {
    return conflictFiles === undefined
      ? null
      : { passed: false, text: files(conflictFiles, resolve) };
  }
  if (checks === null) return null;
  if (state === "checksFailed") {
    const failed = checks.total - checks.passed;
    return failed > 0
      ? {
          passed: false,
          text: resolve(
            msg`${plural({ failed }, { one: "1 failed", other: part`${{ failed }} failed` })}`,
          ),
        }
      : null;
  }
  if ((state === "open" || state === "merged") && checks.state === "passed") {
    const { passed, total } = checks;
    return { passed: true, text: resolve(msg`Checks ${{ passed }}/${{ total }}`) };
  }
  return null;
}

export const taskCardConflictText = (count: number | undefined, resolve: M = mSource): string =>
  count === undefined
    ? resolve(msg("Changed in the same place as the main branch"))
    : resolve(
        msg`${plural(
          { count },
          {
            one: "1 file changed in the same place as the main branch",
            other: part`${{ count }} files changed in the same place as the main branch`,
          },
        )}`,
      );

const list = (items: ReadonlyArray<string>, resolve: M) =>
  items.reduce((before, next) =>
    resolve(msg({ context: "joins the items of a list" })`${{ before }}, ${{ next }}`),
  );

export interface TaskCardTextOptions {
  readonly resolve?: M;
  /** A time of day the reader's own way, such as "Friday 9:00". */
  readonly formatWhen?: (iso: string) => string;
}

function runningText(card: TaskCardSummary, resolve: M): string {
  const [first, ...others] = card.working;
  if (card.activity === "merging" && first?.doing === undefined) return resolve(msg("Merging"));
  const nameOf = (member: TaskCardSummary["working"][number]) =>
    member.lead === true ? resolve(msg("Project lead")) : member.name;
  const own =
    card.activity === "resolving"
      ? card.pullRequest?.conflictFiles === undefined
        ? resolve(msg("Resolving conflicts"))
        : resolve(
            msg`Resolving conflicts in ${plural(
              { count: card.pullRequest.conflictFiles },
              { one: "1 file", other: part`${{ count: card.pullRequest.conflictFiles }} files` },
            )}`,
          )
      : null;
  if (first === undefined) {
    return (
      own ??
      resolve(
        card.autoStarted === true
          ? msg("Started by itself overnight")
          : msg("Project lead is setting things up"),
      )
    );
  }
  if (others.length > 0) {
    const count = card.working.length;
    const names = list([...new Set(card.working.map(nameOf))], resolve);
    return resolve(
      msg`${plural({ count }, { other: part`${{ count }} members at work: ${{ names }}` })}`,
    );
  }
  const name = nameOf(first);
  const says = (what: string) => resolve(msg`${{ name }}: ${{ what }}`);
  if (own !== null) return says(own);
  if (card.activity === "reworking" && card.reworkCount > 0) {
    const times = card.reworkCount;
    const doing = first.doing;
    return says(
      doing === undefined
        ? resolve(msg`Rework ${{ times }}`)
        : resolve(msg`Rework ${{ times }}: ${{ doing }}`),
    );
  }
  return first.doing === undefined ? resolve(msg`${{ name }} is at work`) : says(first.doing);
}

function waitingText(
  waiting: NonNullable<TaskCardSummary["waiting"]>,
  resolve: M,
  formatWhen: TaskCardTextOptions["formatWhen"],
): string {
  if (waiting.note !== undefined) return waiting.note;
  const when =
    waiting.until === undefined || formatWhen === undefined ? null : formatWhen(waiting.until);
  switch (waiting.reason) {
    case "user":
      return resolve(msg("You said when there is time"));
    case "paused":
      return resolve(msg("You stopped it"));
    case "hold":
      return resolve(
        isHeldShip(waiting) ? msg("You said not to go live yet") : msg("You said not to merge yet"),
      );
    case "time":
      return when === null
        ? resolve(msg("Asks you again later"))
        : resolve(msg`Asks you again ${{ when }}`);
    case "quota":
      return when === null
        ? resolve(msg("Waiting for quota"))
        : resolve(msg`Waiting for quota, starts after the reset ${{ when }}`);
    case "blocked":
      return resolve(msg("Waiting for another task"));
    case "queued":
      return resolve(msg("In line to start"));
  }
}

/** The one line that says how a card goes, the same in the list, the chat and the details. */
export function taskCardStatusText(
  card: TaskCardSummary,
  { resolve = mSource, formatWhen }: TaskCardTextOptions = {},
): string {
  // Before the start the line only repeats the description.
  if (card.status === "draft") return taskCardAsksAtText(card.asksAt, resolve);
  if (card.statusLine !== null) return card.statusLine;
  switch (card.status) {
    case "running":
      return runningText(card, resolve);
    case "waiting":
      return card.waiting === null
        ? taskCardStateLabel("waiting", resolve)
        : waitingText(card.waiting, resolve, formatWhen);
    case "done":
      return card.pullRequest?.state === "merged"
        ? taskCardPullRequestLabel("merged", resolve)
        : taskCardStateLabel("done", resolve);
    case "idea":
    case "dropped":
      return taskCardStateLabel(card.status, resolve);
    default:
      return taskCardQuestionText(card, resolve);
  }
}

export function taskCardQuestionText(card: TaskCardSummary, resolve: M = mSource): string {
  const { ask, title } = card;
  if (ask === null) {
    return card.status === "conflict"
      ? resolve(msg("It conflicts with the main branch. Resolve that?"))
      : taskCardStateLabel(card.status, resolve);
  }
  if (ask.question !== null) return ask.question;
  const who = ask.cause?.who;
  switch (ask.cause?.kind) {
    case "conflictResolved":
      return resolve(msg("Conflicts are resolved. Merge it?"));
    case "noResult":
      return who === undefined
        ? resolve(msg("No result came back. Assign it again?"))
        : resolve(msg`${{ who }} returned no result. Assign it again?`);
    case "draftMissing": {
      const draft = ask.cause.draft;
      return draft === undefined
        ? resolve(msg("A design has not come back. Assign it again?"))
        : resolve(msg`Design ${{ draft }} has not come back. Assign it again?`);
    }
    case "quota":
      return who === undefined
        ? resolve(msg("Out of quota. Who should do this instead?"))
        : resolve(msg`${{ who }} is out of quota. Who should do this instead?`);
    case "mergeFailed":
      return resolve(msg("The merge failed. Try again?"));
    case "shipFailed":
      return resolve(msg("It did not go live. Try again?"));
    case undefined:
  }
  switch (ask.gate) {
    case "dispatch":
      return resolve(msg("Start it?"));
    case "plan":
      return resolve(msg("Go ahead with this plan?"));
    case "pick":
      return resolve(msg`Which design for “${{ title }}”?`);
    case "check":
      return resolve(msg("QA passed. Accept it?"));
    case "conflict":
      return resolve(msg("It conflicts with the main branch. Resolve that?"));
    case "merge":
      return resolve(msg("Merge it?"));
    case "ship":
      return resolve(msg`Is “${{ title }}” ready to go live?`);
    case "approve":
      return resolve(msg("Allow this?"));
    case "error":
      return resolve(msg("Something went wrong. Assign it again?"));
    case "question":
      return taskCardStateLabel(card.status, resolve);
  }
}

export interface TaskCardNote {
  readonly text: string | null;
  /** Follows the text, in green and red. */
  readonly lines: { readonly additions: number; readonly deletions: number } | null;
  readonly unverified: string | null;
}

/** The smaller text under the question. Null when there is nothing to add. */
export function taskCardNote(
  card: TaskCardSummary,
  /** Only the full card knows it. Null leaves the verdict out until it is loaded. */
  qa: TaskCard["qa"],
  resolve: M = mSource,
): TaskCardNote | null {
  const { ask, pullRequest } = card;
  const missing = ask?.unverified ?? qa?.unverified ?? [];
  const items = missing.length > 0 ? list(missing, resolve) : null;
  const unverified = items === null ? null : resolve(msg`Not tested: ${{ items }}`);
  const note = (text: string | null, lines: TaskCardNote["lines"] = null) =>
    text === null && unverified === null ? null : { text, lines, unverified };
  if (ask?.detail !== undefined) return note(ask.detail);
  if (card.status === "conflict") {
    const conflict = taskCardConflictText(pullRequest?.conflictFiles, resolve);
    return {
      text: card.asksAt.includes("merge")
        ? resolve(msg`${{ conflict }}. You will still be asked before the merge`)
        : conflict,
      lines: null,
      unverified: null,
    };
  }
  // Going live is judged like a merge while its pull request is still open.
  if (ask?.gate !== "merge" && !(ask?.gate === "ship" && pullRequest?.state === "open")) {
    return note(null);
  }
  const changed = pullRequest?.changedFiles ?? null;
  const change =
    changed === null
      ? null
      : resolve(
          msg`${plural(
            { count: changed },
            { one: "1 file changed", other: part`${{ count: changed }} files changed` },
          )}`,
        );
  const text =
    qa?.verdict !== "passed"
      ? change
      : change === null
        ? resolve(msg("QA passed"))
        : resolve(msg`QA passed. ${{ change }}`);
  return note(
    text,
    change !== null && pullRequest?.additions != null && pullRequest.deletions !== null
      ? { additions: pullRequest.additions, deletions: pullRequest.deletions }
      : null,
  );
}

const ANSWER_LABELS: Readonly<
  Record<Exclude<TaskCardAnswer, "viewDrafts" | "useReturned">, string | Msg> & {
    viewReport: string | Msg;
  }
> = {
  merge: msg("Merge"),
  hold: msg({ context: "put a merge off" })`Not now`,
  resolve: msg("Resolve conflicts"),
  viewPr: msg("View PR"),
  viewReport: msg("View report"),
  accept: msg({ context: "accept finished work" })`Accept`,
  rework: msg({ context: "send finished work back" })`Rework`,
  approve: msg({ context: "approve a plan or design" })`Approve`,
  reject: msg({ context: "answer to a permission request" })`Deny`,
  ship: msg("Go live"),
  viewResult: msg("View result"),
  retry: msg("Assign again"),
  stop: msg("Stop for now"),
};
const isAnswer = (id: string): id is keyof typeof ANSWER_LABELS => Object.hasOwn(ANSWER_LABELS, id);

export function taskCardAnswerLabel(
  { id, label }: Pick<TaskCardPromptButton, "id" | "label">,
  ask: Pick<TaskCardAsk, "gate" | "demoVersions" | "cause"> | null,
  resolve: M = mSource,
): string {
  // The contract gets `draftNumber` from the server's side.
  const version: (TaskCardDemoVersion & { readonly draftNumber?: number }) | undefined =
    ask?.demoVersions?.find(({ versionId }) => versionId === id);
  if (version !== undefined) {
    const draft = version.draftNumber;
    return draft === undefined
      ? (label ?? version.label)
      : resolve(msg({ context: "a numbered design to choose" })`Design ${{ draft }}`);
  }
  if (label !== null) return label;
  const count = ask?.demoVersions?.length ?? 0;
  // Two and three have their own words because Chinese counts drafts with 两 and 三.
  if (id === "viewDrafts") {
    if (count === 2) return resolve(msg("View both designs"));
    if (count === 3) return resolve(msg("View all three designs"));
    return resolve(msg("View designs"));
  }
  if (id === "useReturned") {
    if (count === 1) return resolve(msg("Use the one design"));
    if (count === 2) return resolve(msg("Use the two designs"));
    return resolve(msg("Use what came back"));
  }
  if (id === "approve" && ask?.gate === "approve") {
    return resolve(msg({ context: "answer to a permission request" })`Allow`);
  }
  const cause = ask?.cause?.kind;
  if (id === "retry" && (cause === "mergeFailed" || cause === "shipFailed")) {
    return resolve(msg({ context: "button after something failed" })`Retry`);
  }
  return isAnswer(id) ? resolve(ANSWER_LABELS[id]) : id;
}

/** Where a card that has not started will stop. */
export function taskCardAsksAtText(
  asksAt: ReadonlyArray<TaskCardGate>,
  resolve: M = mSource,
): string {
  const labels = TASK_CARD_GATES.filter(
    (gate) => gate !== "dispatch" && gate !== "conflict" && asksAt.includes(gate),
  ).map((gate) => taskCardGateLabel(gate, resolve));
  if (labels.length === 0) return resolve(msg("Does not stop to ask you on the way"));
  const gates = list(labels, resolve);
  return resolve(msg`Stops to ask you: ${{ gates }}`);
}

const ERROR_LABELS: Readonly<Record<TaskCardError["code"], string | Msg>> = {
  not_found: msg("This task is no longer there"),
  conflict: msg("This task just changed. Look at it again first"),
  invalid_action: msg("That is not possible right now"),
  needs_answer: msg("Answer the open question first"),
  undelivered: msg("It did not reach the project lead. Send it again"),
  forbidden: msg("You are not allowed to do that"),
  unreachable: msg("That computer cannot be reached"),
  unavailable: msg("This computer does not support that yet. Update it and try again"),
  failed: msg("That did not work. Try again"),
};
export function taskCardErrorText(error: unknown, resolve: M = mSource): string {
  const code =
    typeof error === "object" && error !== null && "_tag" in error && "code" in error
      ? error.code
      : null;
  return resolve(
    typeof code === "string" && Object.hasOwn(ERROR_LABELS, code)
      ? ERROR_LABELS[code as TaskCardError["code"]]
      : ERROR_LABELS.failed,
  );
}
