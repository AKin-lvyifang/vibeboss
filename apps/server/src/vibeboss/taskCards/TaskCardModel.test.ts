import { ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_TASK_CARD_SETTINGS as defaults,
  TaskCardError,
  type TaskCardQa,
} from "@t3tools/contracts/vibebossTaskCards";
import { expect, it } from "@effect/vitest";
import * as Model from "./TaskCardModel.ts";

const at = "2027-01-01T00:00:00.000Z";
const projectId = ProjectId.make("project");
const heads = [{ host: "github.com", repository: "team/app", number: 1, headSha: "one" }];
const qa: TaskCardQa = {
  at,
  selfChecked: false,
  verdict: "passed",
  unverified: [],
  commits: ["one"],
  planVersion: 1,
};
const base = () =>
  Model.create(
    {
      id: "card",
      number: 1,
      projectId,
      projectTitle: "Test",
      title: "Work",
      description: "Finish it",
      size: "medium",
      kind: "feature",
      stage: "active",
      origin: "lead",
      at,
    },
    defaults,
  );
const grant = { gate: "merge", scope: "standing", quote: "做完就合", at } as const;
const planned = (): Model.State => ({
  ...base(),
  qa,
  steps: [
    { id: "s1", title: "Build", state: "done", ask: false },
    { id: "s2", title: "Merge", state: "todo", gate: "merge", ask: true },
    { id: "s3", title: "Ship", state: "todo", gate: "ship", ask: true },
  ],
  grants: [grant],
});
function valid(result: Model.State | TaskCardError) {
  if (Model.isError(result)) throw result;
  return result;
}

it("retains completed work and pinned decisions, retires removed IDs and invalidates the old answer and QA", () => {
  const card = planned();
  const next = valid(
    Model.replan(
      {
        ...card,
        ask: { id: "a", gate: "merge", question: "merge?", options: [], askedAt: at },
        steps: card.steps.map((s) => (s.id === "s2" ? { ...s, ask: false, askPinned: true } : s)),
      },
      {
        size: "large",
        steps: [
          { title: "Check", gate: "check" },
          { id: "s2", title: "Merge", gate: "merge" },
        ],
        cutReason: "No release",
      },
      defaults,
      at,
    ),
  );
  expect(next.steps).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: "s1", state: "done" }),
      expect.objectContaining({ id: "s2", ask: false, askPinned: true }),
      expect.objectContaining({ id: "s3", state: "cut", cutReason: "No release" }),
      expect.objectContaining({ id: "s4", title: "Check" }),
    ]),
  );
  expect(next).toMatchObject({ planVersion: 2, qa: null, ask: null, grants: [] });
  expect(Model.currentStep(next.steps)?.id).toBe("s4");
  expect(Model.toCard(next)).toMatchObject({ stepsDone: 1, stepsTotal: 3 });
  expect(
    Model.replan(next, { size: "large", steps: [{ id: "s3", title: "stale" }] }, defaults, at),
  ).toBeInstanceOf(TaskCardError);
});

it("counts a phase once, skips cut children and keeps history when replacing its remaining work", () => {
  const card = valid(
    Model.replan(
      base(),
      {
        size: "medium",
        steps: [
          { title: "Build", children: [{ title: "A" }, { title: "B" }] },
          { title: "Review", gate: "check" },
        ],
      },
      defaults,
      at,
    ),
  );
  const [phase, review] = card.steps;
  const [a, b] = phase!.children!;
  const next = valid(
    Model.replan(
      { ...card, steps: [{ ...phase!, children: [{ ...a!, state: "done" }, b!] }, review!] },
      {
        size: "medium",
        steps: [
          { id: phase!.id, title: "Build", children: [] },
          { id: review!.id, title: "Review", gate: "check" },
        ],
      },
      defaults,
      at,
    ),
  );
  expect(next.steps[0]?.children?.map((s) => s.state)).toEqual(["done", "cut"]);
  expect(Model.toCard(next)).toMatchObject({ stepsDone: 1, stepsTotal: 2 });
  expect(Model.currentStep(next.steps)?.id).toBe(review!.id);
});

it("stamps project overrides, preserves the stamp across settings changes and reapplies on resize", () => {
  const settings = Model.patchSettings(defaults, {
    kind: "gate",
    projectId,
    gate: "merge",
    size: "medium",
    ask: false,
  });
  const project = valid(
    Model.replan(
      { ...base(), provisional: true },
      { size: "medium", steps: [{ title: "Merge", gate: "merge" }] },
      settings,
      at,
    ),
  );
  expect(Model.toCard(project).asksAt).not.toContain("merge");
  const retained = valid(
    Model.replan(project, { size: "medium", steps: project.steps }, defaults, at),
  );
  expect(retained.steps[0]?.ask).toBe(false);
  const larger = valid(
    Model.replan(retained, { size: "large", steps: retained.steps }, defaults, at),
  );
  expect(Model.toCard(larger).asksAt).toContain("merge");
  expect(Model.patchSettings(settings, { kind: "resetProject", projectId })).toEqual(defaults);
});

it("requires a fresh decision for provisional and ambiguous work, but leaves unrelated threads alone", () => {
  expect(Model.mergeBlock(null, heads)).toBeNull();
  expect(Model.mergeBlock("asking", heads)).toBe("asking");
  expect(Model.mergeBlock("ambiguous", heads)).toBe("ambiguous");
  expect(Model.mergeBlock(planned(), null)).toBe("unknown_heads");
  expect(Model.mergeBlock({ ...planned(), provisional: true, grants: [] }, heads)).toBe(
    "authorization",
  );
});

it("blocks unfinished prerequisites, missing or failed QA and self-checks beyond small tasks", () => {
  const card = planned();
  expect(
    Model.mergeBlock({ ...card, steps: card.steps.map((s) => ({ ...s, state: "todo" })) }, heads),
  ).toBe("steps");
  expect(Model.mergeBlock({ ...card, qa: null }, heads)).toBe("qa");
  expect(
    Model.mergeBlock(
      { ...card, size: "small", qa: { ...qa, verdict: "failed", selfChecked: true } },
      heads,
    ),
  ).toBe("qa");
  expect(Model.mergeBlock({ ...card, qa: { ...qa, selfChecked: true } }, heads)).toBe("qa");
  expect(
    Model.mergeBlock({ ...card, size: "small", qa: { ...qa, selfChecked: true } }, heads),
  ).toBeNull();
});

it("matches every tested repo and commit and the current plan before considering authorization", () => {
  const card = planned();
  expect(Model.mergeBlock(card, [{ ...heads[0]!, headSha: "two" }])).toBe("qa_heads");
  expect(
    Model.mergeBlock(card, [
      ...heads,
      { ...heads[0]!, repository: "another/app", headSha: "unverified" },
    ]),
  ).toBe("qa_heads");
  expect(Model.mergeBlock({ ...card, planVersion: 2 }, heads)).toBe("qa_plan");
  expect(Model.mergeBlock({ ...card, grants: [] }, heads)).toBe("authorization");
  expect(Model.mergeBlock(card, heads)).toBeNull();
});

it("expires once on push, retains standing through re-plans until the card grows to large", () => {
  const card = planned();
  const newer = [{ ...heads[0]!, headSha: "two" }];
  const once = { ...grant, scope: "once" as const, heads };
  expect(Model.mergeBlock({ ...card, grants: [once] }, heads)).toBeNull();
  expect(
    Model.mergeBlock({ ...card, qa: { ...qa, commits: ["two"] }, grants: [once] }, newer),
  ).toBe("authorization");
  const updated = valid(
    Model.replan(card, { size: "medium", steps: [card.steps[1]!] }, defaults, at),
  );
  expect(
    Model.mergeBlock({ ...updated, qa: { ...qa, planVersion: 2, commits: ["two"] } }, newer),
  ).toBeNull();
  const large = valid(
    Model.replan(updated, { size: "large", steps: [card.steps[1]!] }, defaults, at),
  );
  expect(Model.mergeBlock({ ...large, qa: { ...qa, planVersion: 3 } }, heads)).toBe(
    "authorization",
  );
});

it("undo restores the prior state within the actual time limit", () => {
  const waiting = valid(Model.move(planned(), "later", at, "Later"));
  expect(Model.toCard(waiting)).toMatchObject({
    status: "waiting",
    statusLine: "Later",
    waiting: { autoStart: false },
  });
  expect(Model.toCard(valid(Model.undo(waiting, at))).status).toBe("running");
  expect(Model.undo(waiting, "2027-01-01T00:00:16.000Z")).toBeInstanceOf(TaskCardError);
});
it("leaves system wording to clients, lists only active workers and keeps the rework count", () => {
  const card = {
    ...base(),
    reworkCount: 2,
    roles: [
      { name: "dev", state: "running" as const, brief: "Build" },
      { name: "qa", state: "done" as const },
    ],
  };
  expect(Model.summary(Model.toCard(card))).toMatchObject({
    statusLine: null,
    working: [{ name: "dev", doing: "Build" }],
    reworkCount: 2,
  });
  const waiting = valid(Model.move({ ...card, stage: "idea" }, "later", at));
  expect(Model.toCard(waiting)).toMatchObject({
    statusLine: null,
    waiting: { reason: "user", autoStart: true },
  });
});

it("retains completed steps when the lead sends the full plan", () => {
  const card = planned();
  const next = valid(Model.replan(card, { size: card.size, steps: card.steps }, defaults, at));
  expect(next.steps.map((s) => s.id)).toEqual(["s1", "s2", "s3"]);
  expect(next.steps[0]?.state).toBe("done");
});
it("requires a real confirmation on provisional work and can proceed after that exact approval", () => {
  const provisional = { ...planned(), provisional: true };
  expect(Model.mergeBlock(provisional, heads)).toBe("authorization");
  expect(
    Model.mergeBlock({ ...provisional, grants: [{ ...grant, scope: "once", heads }] }, heads),
  ).toBeNull();
});
it("prevents a size-only edit from reusing a previous test or a stale approval", () => {
  const card = planned();
  const large = Model.resize(card, "large", defaults, at);
  expect(large.qa).toBeNull();
  const moved = Model.resize(card, card.size, defaults, at, ProjectId.make("other"));
  for (const changed of [moved, large]) {
    expect(changed.grants).toEqual([]);
    expect(changed.meta?.revokedAt).toMatchObject({ merge: at, ship: at });
  }
  expect(Model.mergeBlock(large, heads)).toBe("qa");
});

it("rejects new work under a completed phase instead of silently dropping it", () => {
  const card = {
    ...base(),
    steps: [
      {
        id: "s1",
        title: "Code",
        state: "done" as const,
        ask: false,
        children: [{ id: "s2", title: "Build", state: "done" as const, ask: false }],
      },
    ],
  };
  expect(
    Model.replan(card, { size: "medium", steps: card.steps }, defaults, at),
  ).not.toBeInstanceOf(TaskCardError);
  expect(
    Model.replan(
      card,
      { size: "medium", steps: [{ ...card.steps[0]!, children: [{ title: "Another" }] }] },
      defaults,
      at,
    ),
  ).toBeInstanceOf(TaskCardError);
});
it("puts conflict ahead of the old merge prompt and shows resolving without stale buttons", () => {
  const card: Model.State = {
    ...planned(),
    ask: { id: "a", gate: "merge", question: null, options: [], askedAt: at },
    meta: {
      merges: [
        {
          ...heads[0]!,
          projectId,
          id: "a",
          state: "asking",
          approved: false,
          expectedHeadSha: "one",
          pins: [{ number: 1, headSha: "one", baseBranch: "main" }],
          planVersion: 1,
        },
      ],
    },
  };
  const pr = {
    ...heads[0]!,
    title: "PR",
    url: "url",
    headBranch: "dev",
    baseBranch: "main",
    checks: null,
    changedFiles: null,
    additions: null,
    deletions: null,
  };
  expect(
    Model.toCard({
      ...card,
      pullRequests: [
        { ...pr, number: 2, state: "conflict" },
        { ...pr, state: "open" },
      ],
    }),
  ).toMatchObject({ status: "confirm", ask: { id: "a" }, pullRequest: { number: 1 } });
  expect(Model.toCard({ ...card, pullRequests: [{ ...pr, state: "conflict" }] })).toMatchObject({
    status: "conflict",
    ask: null,
  });
  expect(Model.toCard({ ...card, pullRequests: [{ ...pr, state: "resolving" }] })).toMatchObject({
    status: "running",
    activity: "resolving",
    ask: null,
  });
});
it("only lists the gates planned for the task, even when the matrix has more", () => {
  expect(Model.toCard(base()).gates.map((g) => g.gate)).toEqual(["merge"]);
  expect(Model.toCard(Model.resize(base(), "large", defaults, at)).asksAt).toEqual([
    "plan",
    "merge",
  ]);
  expect(Model.toCard({ ...base(), kind: "doc" }).gates).toEqual([]);
  expect(Model.toCard({ ...base(), plannedGates: ["pick", "ship"] }).asksAt).toEqual([
    "pick",
    "ship",
  ]);
  expect(
    Model.toCard({
      ...base(),
      steps: [{ id: "s1", title: "Check", ask: false, state: "todo", gate: "check" }],
    }).asksAt,
  ).toEqual([]);
});
it("marks one phase per dot and identifies the lead alongside active workers", () => {
  const card = {
    ...base(),
    lead: { running: true },
    roles: [{ name: "dev", state: "running" as const }],
    steps: [
      {
        id: "s1",
        title: "Code",
        ask: false,
        state: "doing" as const,
        children: [{ id: "s2", title: "Build", ask: false, state: "doing" as const }],
      },
      { id: "s3", title: "Cut", ask: false, state: "cut" as const },
    ],
  };
  expect(Model.toCard(card)).toMatchObject({
    working: [{ name: "", lead: true, doing: "Build" }, { name: "dev" }],
    stepMarks: ["doing"],
  });
  expect(
    Model.toCard({
      ...card,
      ask: { id: "a", gate: "question", question: "Which?", options: [], askedAt: at },
    }).stepMarks,
  ).toEqual(["asking"]);
  expect(Model.toCard({ ...card, roles: [], steps: [] }).working).toEqual([]);
});
it("drops one-time authority but preserves it on a timely undo", () => {
  const c = { ...planned(), grants: [grant, { ...grant, scope: "once" as const, heads }] };
  const dropped = valid(Model.move(c, "drop", at));
  expect(dropped.grants).toEqual([grant]);
  expect(valid(Model.undo(dropped, at)).grants).toEqual(c.grants);
});
it("refuses changing the gate or step that is waiting for an answer", () => {
  const c = {
    ...planned(),
    ask: { id: "a", gate: "merge" as const, question: null, options: [], askedAt: at },
  };
  expect(Model.setAsk(c, { gate: "merge" }, false, at)).toBeInstanceOf(TaskCardError);
  expect(Model.setAsk(c, { stepId: "s2" }, false, at)).toBeInstanceOf(TaskCardError);
});

it("requires a fresh decision after pinning a gate or its step and checks only requested heads", () => {
  for (const target of [{ gate: "merge" } as const, { stepId: "s2" }]) {
    expect(Model.mergeBlock(valid(Model.setAsk(planned(), target, true, at)), heads)).toBe(
      "authorization",
    );
  }
});
it("covers individual PRs in a larger QA and permission set", () => {
  const both = [...heads, { ...heads[0]!, number: 2 }];
  const c = {
    ...planned(),
    qa: { ...qa, commits: ["one"] },
    grants: [{ ...grant, scope: "once" as const, heads: both }],
  };
  expect(Model.mergeBlock(c, heads)).toBeNull();
  expect(Model.mergeBlock(c, [])).toBe("unknown_heads");
});

const assignment = (id: string, state: Model.Member["state"]): Model.Member => ({
  name: "layout",
  title: "@layout：设计 · 报头",
  threadId: ThreadId.make(id),
  stepId: "s1",
  taskId: id,
  state,
});
const design = (id: string, state: Model.Member["state"]): Model.Member => ({
  ...assignment(id, state),
  designRun: RunId.make("round"),
});

it("keeps both drafts from one member, including the unselected draft and only the latest revision", () => {
  const roles = [
    { ...design("red", "stopped"), notPicked: true as const },
    design("blue", "done"),
    { ...design("blue", "done"), taskId: "blue-v2" },
  ];
  expect(Model.toCard({ ...base(), roles }).roles).toMatchObject([
    { taskId: "red", notPicked: true, state: "stopped" },
    { taskId: "blue-v2", state: "done" },
  ]);
});

it("replaces a failed draft on retry without discarding the other submitted draft", () => {
  const roles = [design("red", "done"), design("failed", "failed"), design("retry", "running")];
  expect(Model.toCard({ ...base(), roles }).roles.map((r) => r.taskId)).toEqual(["red", "retry"]);
});

it("keeps only the latest ordinary assignment to the same member on a step", () => {
  const roles = [assignment("first", "done"), assignment("second", "running")];
  expect(Model.toCard({ ...base(), roles }).roles.map((r) => r.taskId)).toEqual(["second"]);
});

it("adds the acceptance step the user turned on when the lead leaves it out", () => {
  const settings = {
    ...defaults,
    gates: { ...defaults.gates, check: { small: true, medium: false, large: false } },
  };
  const plan = (card: Model.State, steps: Parameters<typeof Model.replan>[1]["steps"]) =>
    valid(Model.replan(card, { size: "small", steps }, settings, at));
  const first = plan(base(), [{ title: "Build" }, { title: "Merge", gate: "merge" }]);
  expect(first.steps.map((s) => [s.id, s.title, s.gate, s.ask])).toEqual([
    ["s1", "Build", undefined, false],
    ["s3", "验收", "check", true],
    ["s2", "Merge", "merge", false],
  ]);
  // Relisting what is there, or only the merge that follows a passed check, adds nothing.
  expect(plan(first, first.steps).steps).toHaveLength(3);
  const checked = {
    ...first,
    steps: first.steps.map((s) => (s.gate === "merge" ? s : { ...s, state: "done" as const })),
  };
  expect(plan(checked, [checked.steps[2]!]).steps).toHaveLength(3);
  // New work after a passed check is accepted again.
  expect(plan(checked, [{ title: "More" }]).steps.at(-1)).toMatchObject({ gate: "check" });
  expect(
    valid(Model.replan(base(), { size: "small", steps: [{ title: "Build" }] }, defaults, at)).steps,
  ).toHaveLength(1);
});
