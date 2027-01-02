import type {
  TaskCard,
  TaskCardAsk,
  TaskCardPullRequest,
  TaskCardSummary,
} from "@t3tools/contracts/vibebossTaskCards";
import { describe, expect, it } from "vite-plus/test";

import {
  taskCardAnswerLabel,
  taskCardAsksAtText,
  taskCardErrorText,
  taskCardNote,
  taskCardQuestionText,
  taskCardStatusText,
} from "./vibebossTaskCardText.ts";
import { taskCardPrompt } from "./vibebossTaskCards.ts";

const at = "2027-01-01T12:00:00.000Z";
const card = (over: Partial<TaskCardSummary> = {}): TaskCardSummary => ({
  id: "card",
  number: 1,
  revision: 1,
  projectId: null,
  projectTitle: "VibeBoss",
  title: "Footer effect",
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
  createdAt: at,
  updatedAt: at,
  ...over,
});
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
const asking = (ask: Partial<TaskCardAsk>, over: Partial<TaskCardSummary> = {}) =>
  card({
    status: "confirm",
    ask: { id: "ask", gate: "merge", question: null, options: [], askedAt: at, ...ask },
    ...over,
  });
const question = (over: TaskCardSummary) => taskCardQuestionText(over);
const passed: TaskCard["qa"] = {
  verdict: "passed",
  unverified: [],
  selfChecked: false,
  commits: [],
  planVersion: 1,
  at,
};

describe("the one line that says how a card goes", () => {
  it("keeps what somebody wrote", () => {
    expect(taskCardStatusText(card({ status: "done", statusLine: "Sent to Lark" }))).toBe(
      "Sent to Lark",
    );
  });

  it("says where a card that has not started will stop, not its description again", () => {
    const draft = card({ status: "draft", statusLine: "The island bends", asksAt: ["merge"] });
    expect(taskCardStatusText(draft)).toBe("Stops to ask you: merge");
    expect(taskCardStatusText({ ...draft, asksAt: [] })).toBe(
      "Does not stop to ask you on the way",
    );
  });

  it("names who is at work", () => {
    expect(taskCardStatusText(card())).toBe("Project lead is setting things up");
    expect(taskCardStatusText(card({ autoStarted: true }))).toBe("Started by itself overnight");
    expect(taskCardStatusText(card({ working: [{ name: "QA", doing: "open it 3 times" }] }))).toBe(
      "QA: open it 3 times",
    );
    expect(taskCardStatusText(card({ working: [{ name: "QA" }] }))).toBe("QA is at work");
    expect(
      taskCardStatusText(
        card({
          working: [{ name: "", lead: true }, { name: "gpt" }, { name: "gpt" }, { name: "front" }],
        }),
      ),
    ).toBe("4 members at work: Project lead, gpt, front");
    expect(
      taskCardStatusText(card({ working: [{ name: "", lead: true, doing: "write the plan" }] })),
    ).toBe("Project lead: write the plan");
  });

  it("says which special step is under way", () => {
    expect(
      taskCardStatusText(
        card({
          activity: "reworking",
          reworkCount: 1,
          working: [{ name: "backend", doing: "size when closed" }],
        }),
      ),
    ).toBe("backend: Rework 1: size when closed");
    expect(
      taskCardStatusText(
        card({
          activity: "resolving",
          pullRequest: pullRequest({ state: "resolving", conflictFiles: 2 }),
          working: [{ name: "backend" }],
        }),
      ),
    ).toBe("backend: Resolving conflicts in 2 files");
    expect(taskCardStatusText(card({ activity: "merging" }))).toBe("Merging");
  });

  it("says why it waits or how it ended", () => {
    const waiting = (over: NonNullable<TaskCardSummary["waiting"]>) =>
      taskCardStatusText(card({ status: "waiting", waiting: over }), {
        formatWhen: () => "Friday 9:00",
      });
    expect(waiting({ reason: "user", autoStart: false })).toBe("You said when there is time");
    expect(waiting({ reason: "paused", autoStart: false })).toBe("You stopped it");
    expect(waiting({ reason: "hold", autoStart: false })).toBe("You said not to merge yet");
    const heldShip = { reason: "hold", gate: "ship", autoStart: false } as const;
    expect(waiting(heldShip)).toBe("You said not to go live yet");
    expect(waiting({ reason: "time", until: at, autoStart: false })).toBe(
      "Asks you again Friday 9:00",
    );
    expect(waiting({ reason: "quota", until: at, autoStart: true })).toBe(
      "Waiting for quota, starts after the reset Friday 9:00",
    );
    expect(waiting({ reason: "blocked", note: "Needs #3 first", autoStart: false })).toBe(
      "Needs #3 first",
    );
    expect(
      taskCardStatusText(card({ status: "done", pullRequest: pullRequest({ state: "merged" }) })),
    ).toBe("Merged");
    expect(taskCardStatusText(card({ status: "done" }))).toBe("Done");
  });

  it("repeats the question while it waits for the user", () => {
    expect(taskCardStatusText(asking({}))).toBe("Merge it?");
  });
});

describe("the question", () => {
  it("is the agent's own when it wrote one", () => {
    expect(question(asking({ gate: "question", question: "Which one?" }))).toBe("Which one?");
  });

  it("is worded from the gate and what went wrong", () => {
    expect(question(asking({ gate: "ship" }))).toBe("Is “Footer effect” ready to go live?");
    expect(question(asking({ gate: "pick" }))).toBe("Which design for “Footer effect”?");
    expect(question(asking({ cause: { kind: "conflictResolved" } }))).toBe(
      "Conflicts are resolved. Merge it?",
    );
    const failed = (cause: NonNullable<TaskCardAsk["cause"]>) =>
      question(asking({ gate: "error", cause }, { status: "error" }));
    expect(failed({ kind: "noResult", who: "QA" })).toBe("QA returned no result. Assign it again?");
    expect(failed({ kind: "draftMissing", draft: 3 })).toBe(
      "Design 3 has not come back. Assign it again?",
    );
    expect(failed({ kind: "quota", who: "Claude" })).toBe(
      "Claude is out of quota. Who should do this instead?",
    );
    expect(question(card({ status: "conflict" }))).toBe(
      "It conflicts with the main branch. Resolve that?",
    );
  });
});

describe("the note under the question", () => {
  it("adds up QA, the change and what nobody tested", () => {
    const merge = asking({ unverified: ["screens above 4K"] }, { pullRequest: pullRequest() });
    expect(taskCardNote(merge, passed)).toEqual({
      text: "QA passed. 1 file changed",
      lines: { additions: 5, deletions: 1 },
      unverified: "Not tested: screens above 4K",
    });
    expect(taskCardNote(merge, null)?.text).toBe("1 file changed");
  });

  it("only promises another question when there will be one", () => {
    const conflict = card({
      status: "conflict",
      pullRequest: pullRequest({ state: "conflict", conflictFiles: 2 }),
    });
    expect(taskCardNote({ ...conflict, asksAt: ["merge"] }, null)?.text).toBe(
      "2 files changed in the same place as the main branch. You will still be asked before the merge",
    );
    expect(taskCardNote(conflict, null)?.text).toBe(
      "2 files changed in the same place as the main branch",
    );
  });

  it("prefers what the agent wrote and is empty without facts", () => {
    expect(taskCardNote(asking({ detail: "Pick 2" }), passed)?.text).toBe("Pick 2");
    expect(taskCardNote(asking({ gate: "plan" }), null)).toBeNull();
  });
});

it("words the answers the server offers itself", () => {
  const labels = (over: TaskCardSummary) =>
    taskCardPrompt(over)?.buttons.map((button) => taskCardAnswerLabel(button, over.ask));
  expect(labels(asking({}))).toEqual(["Not now", "Merge"]);
  expect(labels(card({ status: "conflict" }))).toEqual(["View PR", "Resolve conflicts"]);
  const version = { threadId: "t" as never, versionId: "v", label: "1" };
  expect(
    labels(
      asking(
        {
          gate: "error",
          cause: { kind: "draftMissing", draft: 3 },
          demoVersions: [version, version],
          options: [
            { id: "useReturned", role: "secondary" },
            { id: "retry", role: "primary" },
          ],
        },
        { status: "error" },
      ),
    ),
  ).toEqual(["Use the two designs", "Assign again"]);
  expect(
    labels(
      asking({
        gate: "pick",
        demoVersions: [1, 2, 3].map((draftNumber) => ({
          ...version,
          versionId: "v" + draftNumber,
          draftNumber,
        })),
        options: [
          { id: "viewDrafts", role: "view" },
          { id: "1", label: "Design 1", role: "secondary" },
        ],
      }),
    ),
  ).toEqual(["View all three designs", "Design 1", "Design 2", "Design 3"]);
  // The merge is tried again, not handed to someone.
  const failed = (kind: "mergeFailed" | "shipFailed" | "noResult") =>
    labels(
      asking(
        {
          gate: "error",
          cause: { kind },
          options: [
            { id: "retry", role: "primary" },
            { id: "stop", role: "secondary" },
          ],
        },
        { status: "error" },
      ),
    );
  expect(failed("mergeFailed")).toEqual(["Stop for now", "Retry"]);
  expect(failed("shipFailed")).toEqual(["Stop for now", "Retry"]);
  expect(failed("noResult")).toEqual(["Stop for now", "Assign again"]);
  // A plan is approved, a command is allowed: the same answer reads differently.
  const approve = { id: "approve", label: null };
  expect(taskCardAnswerLabel(approve, { gate: "plan" })).toBe("Approve");
  expect(taskCardAnswerLabel(approve, { gate: "approve" })).toBe("Allow");
  const hold = { id: "hold", label: null };
  expect(taskCardAnswerLabel(hold, { gate: "ship" })).toBe("Not yet");
  expect(taskCardAnswerLabel(hold, { gate: "merge" })).toBe("Not now");
});

it("says where a card will stop, in the order it gets there", () => {
  expect(taskCardAsksAtText(["merge", "plan", "conflict", "pick"])).toBe(
    "Stops to ask you: plan, design, merge",
  );
  expect(taskCardAsksAtText(["conflict"])).toBe("Does not stop to ask you on the way");
});

it("has a sentence for every error code and for unknown failures", () => {
  expect(taskCardErrorText({ _tag: "TaskCardError", code: "unavailable", detail: "x" })).toBe(
    "This computer does not support that yet. Update it and try again",
  );
  expect(taskCardErrorText(new Error("socket"))).toBe("That did not work. Try again");
});

it("numbers a design where the server says which one it is", () => {
  const version = { threadId: "t" as never, versionId: "v", label: "1" };
  const ask = (over: object) => ({
    gate: "pick" as const,
    demoVersions: [{ ...version, ...over }],
  });
  const button = { id: "v", label: "Calm" };
  expect(taskCardAnswerLabel(button, ask({ draftNumber: 2 }))).toBe("Design 2");
  expect(taskCardAnswerLabel(button, ask({}))).toBe("Calm");
  expect(taskCardAnswerLabel({ ...button, label: null }, ask({}))).toBe("1");
});
