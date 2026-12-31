import { it, expect } from "@effect/vitest";
import * as Cards from "./TaskCards.ts";
import { TASK_CARD_METHODS as M } from "@t3tools/contracts/vibebossTaskCards";
import * as Tools from "./TaskCardTools.ts";
import { EnvironmentId, ProjectId, ThreadId, MessageId } from "@t3tools/contracts/baseSchemas";
import type { PullRequestActionInput } from "@t3tools/contracts/pullRequest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import { ensureVibeBossSchema } from "../VibeBossSchema.ts";
import * as Store from "./TaskCardStore.ts";
import * as Model from "./TaskCardModel.ts";
import * as Merge from "./TaskCardMerge.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { ServerConfig } from "../../config.ts";
import * as Actions from "./TaskCardActions.ts";
import * as Memory from "../ProjectMemory.ts";
import * as Files from "./TaskCardFiles.ts";
import { error } from "./TaskCardActions.ts";
const db = NodeSqliteClient.layer({ filename: ":memory:" });
const threadId = ThreadId.make("main"),
  projectId = ProjectId.make("test");
const ref = { host: "github.com", repository: "org/sample", number: 2, projectId };
const make = Effect.gen(function* () {
  yield* ensureVibeBossSchema();
  const store = yield* Store.make;
  const actions: PullRequestActionInput[] = [],
    messages: string[] = [];
  let sha = "a",
    base = "main",
    state: Merge.Inspection["state"] = "open",
    conflict = false,
    pending = false,
    failure = false,
    queued = false,
    timeout = false;
  const inspect = (number: number): Merge.Inspection => ({
    number,
    title: "Example",
    isDraft: false,
    additions: 1,
    deletions: 0,
    changedFiles: 1,
    url: "https://github.com/org/sample/pull/" + number,
    headBranch: "feature",
    baseBranch: base,
    headSha: number === 2 ? sha : "b",
    state,
    mergeability: conflict ? "conflicting" : "mergeable",
    autoMergeEnabled: queued,
    checks: [
      {
        name: "ci",
        status: failure ? "failure" : pending ? "pending" : "success",
        description: null,
        url: null,
      },
    ],
  });
  const notifications: string[] = [];
  const ports: Parameters<typeof Merge.make>[1] = {
    inspect: (r) => Effect.succeed(inspect(r.number)),
    layers: () => Effect.succeed({ numbers: [1, 2], stackNumber: 4 }),
    send: (m) =>
      Effect.sync(() => {
        messages.push(m.text);
      }),
    run: (i) =>
      Effect.gen(function* () {
        actions.push(i);
        if (timeout) {
          state = "merged";
          return yield* error("unreachable", "timeout");
        }
        return undefined;
      }),
    settle: () => Effect.void,
    notify: (s) =>
      Effect.sync(() => {
        notifications.push(Model.toCard(s).status);
      }),
  };
  const api = Merge.make(store, ports);
  const seed = {
    projectId,
    projectTitle: "Test",
    leadThreadId: threadId,
    stage: "active",
    origin: "lead",
    kind: "feature",
    size: "small",
    description: "Ship",
    title: "Ship",
  } as const;
  const init = Effect.gen(function* () {
    yield* store.create({ ...seed, id: "a" });
    yield* api.sync(threadId, ref);
    yield* store.change({ kind: "qa", input: { id: "a" } }, (s, at) => ({
      ...s,
      steps: [{ id: "s1", title: "Land", gate: "merge", state: "todo", ask: false }],
      qa: {
        at,
        heads: Model.currentHeads(s),
        verdict: "passed",
        selfChecked: true,
        unverified: [],
        planVersion: s.planVersion,
      },
    }));
  });
  const request = { ...ref, expectedHeadSha: "a", mergeMethod: "squash" as const, auto: true };
  const confirm = () =>
    Effect.gen(function* () {
      const c = yield* store.get("a");
      return yield* api.pr(c, {
        kind: "answer",
        cardId: "a",
        requestId: "yes",
        input: { askId: c.ask?.id, optionId: "merge" },
      });
    });
  return {
    api,
    store,
    seed,
    ports,
    init,
    request,
    confirm,
    actions,
    messages,
    notifications,
    change: (input: {
      sha?: string;
      base?: string;
      state?: typeof state;
      conflict?: boolean;
      pending?: boolean;
      failure?: boolean;
      queued?: boolean;
      timeout?: boolean;
    }) => {
      sha = input.sha ?? sha;
      base = input.base ?? base;
      state = input.state ?? state;
      conflict = input.conflict ?? false;
      pending = input.pending ?? false;
      failure = input.failure ?? false;
      queued = input.queued ?? false;
      timeout = input.timeout ?? false;
    },
  };
});
it.effect(
  "stops even with automatic permission, confirms once and ticks only on a host merge",
  () =>
    Effect.gen(function* () {
      const f = yield* make;
      expect(yield* f.api.before(threadId, f.request)).toBe(false);
      yield* f.init;
      expect((yield* Effect.flip(f.api.before(threadId, f.request))).code).toBe("needs_answer");
      expect(f.actions).toHaveLength(0);
      const accepted = yield* f.confirm();
      expect(accepted.stepsDone).toBe(0);
      expect(accepted.pullRequest).toMatchObject({
        state: "merging",
        checks: { state: "passed", total: 1, passed: 1 },
      });
      expect(f.actions).toMatchObject([
        { action: "merge", mergeMethod: "squash", expectedHeadSha: "a" },
      ]);
      f.change({ state: "merged" });
      yield* f.api.sync(threadId, ref);
      const finished = yield* f.store.get("a");
      expect(Model.toCard(finished)).toMatchObject({
        stepsDone: 1,
        status: "done",
        unread: true,
        finishedAt: expect.any(String),
      });
      yield* f.api.sync(threadId, ref, true);
      expect(f.notifications.filter((s) => s === "done")).toHaveLength(1);
    }).pipe(Effect.provide(db)),
);
it.effect(
  "rejects a stale head, changed target branch, unreadable stack and untested lower layer",
  () =>
    Effect.gen(function* () {
      const f = yield* make;
      yield* f.init;
      yield* Effect.flip(f.api.before(threadId, f.request));
      f.change({ sha: "changed" });
      yield* Effect.flip(f.confirm());
      f.change({ sha: "a" });
      yield* Effect.flip(f.api.before(threadId, f.request));
      f.change({ base: "release" });
      yield* Effect.flip(f.confirm());
      yield* Effect.flip(f.api.before(threadId, { ...f.request, unreadable: true }));
      yield* Effect.flip(f.api.before(threadId, { ...f.request, numbers: [1, 2], stackNumber: 4 }));
      expect(f.actions).toHaveLength(0);
    }).pipe(Effect.provide(db)),
);
it.effect(
  "blocks failed checks, routes conflict resolution, cancels queued merges and reconciles timeouts",
  () =>
    Effect.gen(function* () {
      const f = yield* make;
      yield* f.init;
      f.change({ failure: true });
      yield* Effect.flip(f.api.before(threadId, f.request));
      expect(Model.toCard(yield* f.store.get("a")).status).toBe("error");
      f.change({ conflict: true });
      yield* f.api.sync(threadId, ref);
      const c = yield* f.store.get("a");
      expect(Model.toCard(c).status).toBe("conflict");
      yield* f.api.pr(c, {
        kind: "pullRequest",
        cardId: "a",
        requestId: "resolve",
        input: { action: "resolve", pullRequest: ref },
      });
      expect(f.messages[0]).toContain("#2");
      f.change({ queued: true });
      yield* f.api.cancelMerge(yield* f.store.get("a"));
      expect(f.actions[0]?.action).toBe("disable-auto-merge");
      yield* f.store.change({ kind: "qa", input: { id: "a" } }, (s, at) => ({
        ...s,
        qa: {
          at,
          heads: Model.currentHeads(s),
          verdict: "passed",
          selfChecked: true,
          unverified: [],
          planVersion: s.planVersion,
        },
      }));
      f.change({ timeout: true });
      yield* Effect.flip(f.api.before(threadId, f.request));
      expect((yield* f.confirm()).stepsDone).toBe(1);
      expect(f.actions).toHaveLength(2);
    }).pipe(Effect.provide(db)),
);

it.effect(
  "refuses ambiguity and asking, and rechecks every head before a user-approved stack merge",
  () =>
    Effect.gen(function* () {
      const f = yield* make;
      yield* f.store.choose(threadId, "asking");
      expect((yield* Effect.flip(f.api.before(threadId, f.request))).code).toBe("needs_answer");
      yield* f.init;
      yield* f.store.create({ ...f.seed, id: "b" });
      expect((yield* Effect.flip(f.api.before(threadId, { ...f.request, number: 8 }))).code).toBe(
        "needs_answer",
      );
      yield* f.store.change({ kind: "drop", input: { id: "b" } }, (s) => ({
        ...s,
        stage: "dropped",
      }));
      yield* f.api.sync(threadId, { ...ref, number: 1 });
      yield* f.store.change({ kind: "qa", input: { id: "a" } }, (s, at) => ({
        ...s,
        qa: {
          verdict: "passed",
          at,
          planVersion: s.planVersion,
          unverified: [],
          heads: Model.currentHeads(s),
          selfChecked: false,
        },
      }));
      expect(
        (yield* Effect.flip(
          f.api.before(threadId, { ...f.request, numbers: [1, 2], stackNumber: 4 }),
        )).code,
      ).toBe("needs_answer");
      yield* f.confirm();
      expect(f.actions).toMatchObject([
        {
          expectedStackHeads: [
            { number: 1, headSha: "b" },
            { number: 2, headSha: "a" },
          ],
          stackNumber: 4,
        },
      ]);
    }).pipe(Effect.provide(db)),
);

it.effect("keeps a single pending continuation when more work follows a confirmed merge", () =>
  Effect.gen(function* () {
    const f = yield* make;
    yield* f.init;
    yield* f.store.change({ kind: "plan", input: { id: "a" } }, (s) => ({
      ...s,
      reason: "正在合并",
      steps: [...s.steps, { id: "s2", title: "部署", state: "todo", ask: false }],
    }));
    yield* f.api.sync(threadId, ref, true);
    yield* f.api.sync(threadId, ref, true);
    expect((yield* f.store.get("a")).reason).toBeUndefined();
    expect(yield* f.store.get("a")).toMatchObject({
      stage: "active",
      meta: { wake: { kind: "merge", text: expect.stringMatching(/#1.*#2.*部署/u) } },
    });
    expect(f.notifications).toHaveLength(0);
  }).pipe(Effect.provide(db)),
);

it.effect(
  "archives the bound task and alerts the host once after approval and platform confirmation, then restores it on rework",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped();
      const stateDir = yield* fs.makeTempDirectoryScoped();
      const f = yield* make;
      const env = EnvironmentId.make("local");
      const files = yield* Files.make(f.store, env).pipe(
        Effect.provideService(ServerConfig, { stateDir } as ServerConfig["Service"]),
      );
      const host = ThreadId.make("super");
      const sent: Actions.Message[] = [];
      const ops = yield* Actions.make(f.store, {
        environmentId: env,
        projects: Effect.succeed([]),
        origin: () => Effect.succeed({ messages: [] }),
        superThread: Effect.succeed(host),
        prepare: () => Effect.die("unexpected"),
        record: () => Effect.void,
        stop: () => Effect.void,
        send: (m) =>
          Effect.sync(() => {
            sent.push(m);
          }),
        pr: (c, op) => f.api.pr(c, op),
      });
      f.ports.notify = ops.notify;
      yield* f.init;
      const card = yield* f.store.change({ kind: "report", input: { id: "a" } }, (s) => ({
        ...s,
        followed: true,
        report: { outcome: "已交付", done: "开发", verified: "测试" },
      }));
      yield* files.deliver(
        yield* files.stage(card, root, { path: "tasks/build.md", content: "设计和测试" }),
      );
      yield* Effect.flip(f.api.before(threadId, f.request));
      const asking = yield* f.store.get("a");
      yield* ops.card({
        kind: "answer",
        cardId: "a",
        requestId: "yes",
        input: { askId: asking.ask?.id, optionId: "merge" },
      });
      yield* f.api.sync(threadId, ref, true);
      yield* f.api.sync(threadId, ref, true);
      yield* files.refresh("a");
      expect((yield* f.store.get("a")).stage).toBe("done");
      const archived = yield* Memory.readFile(root, "archive/build.md");
      expect(archived.content).toContain("完成备注");
      expect(archived.content).toContain("已交付");
      expect(yield* Memory.readOptional(yield* Memory.folderOf(root), "tasks/build.md")).toBeNull();
      expect(sent.filter((m) => m.threadId === host && m.text.includes("已完成"))).toHaveLength(1);
      expect(sent.filter((m) => m.threadId === threadId)).toHaveLength(0);
      yield* ops.card({ kind: "rework", cardId: "a", requestId: "redo", input: { text: "修改" } });
      yield* files.refresh("a");
      expect((yield* Memory.readFile(root, "tasks/build.md")).content).toContain("设计和测试");
      expect(
        yield* Memory.readOptional(yield* Memory.folderOf(root), "archive/build.md"),
      ).toBeNull();
    }).pipe(Effect.provide(Layer.merge(db, NodeServices.layer))),
);

it.effect("marks an external merge without a matching plan step as unrecorded", () =>
  Effect.gen(function* () {
    const f = yield* make;
    yield* f.init;
    yield* f.store.change({ kind: "plan", input: { id: "a" } }, (s) => ({
      ...s,
      steps: [{ id: "s2", title: "部署", state: "todo", ask: false }],
    }));
    yield* f.api.sync(threadId, ref, true);
    const c = yield* f.store.get("a");
    expect(c.unrecorded).toContain("#2");
    expect(c.meta?.unrecordedEvent?.id).toBeTruthy();
    expect(c.stage).toBe("active");
  }).pipe(Effect.provide(db)),
);

it.effect("closes reported work when the last PR closes", () =>
  Effect.gen(function* () {
    const f = yield* make;
    yield* f.init;
    yield* f.store.change({ kind: "finish", input: { id: "a" } }, (s) => ({
      ...s,
      steps: [{ id: "s2", title: "修改", state: "done", ask: false }],
      report: { outcome: "已交付", done: "完成文档", verified: "已检查" },
    }));
    f.change({ state: "closed" });
    yield* f.api.sync(threadId, ref);
    expect((yield* f.store.get("a")).stage).toBe("done");
    expect(f.notifications).toEqual(["done"]);
  }).pipe(Effect.provide(db)),
);

const superId = ThreadId.make("super");
const fakeTools = (f: Effect.Success<typeof make>, current: () => string) =>
  Effect.gen(function* () {
    const env = EnvironmentId.make("local");

    const io: Actions.Ports = {
      environmentId: env,
      projects: Effect.succeed([]),
      origin: () =>
        Effect.succeed({
          messages: [
            {
              threadId: superId,
              environmentId: env,
              messageId: MessageId.make(current()),
              createdAt: "1970-01-01T00:00:01.000Z",
              text: current(),
              attachments: [],
            },
          ],
        }),
      send: f.ports.send,
      superThread: Effect.succeed(null),
      prepare: () => Effect.die("unexpected"),
      stop: () => Effect.void,
      record: () => Effect.void,
      pr: f.api.pr,
      cancelMerge: f.api.cancelMerge,
    };
    return Tools.make(f.store, yield* Actions.make(f.store, io), io);
  });
const click = (f: Effect.Success<typeof make>, id = "a", requestId = "click") =>
  Effect.gen(function* () {
    const c = yield* f.store.get(id);
    return yield* f.api.pr(c, {
      kind: "pullRequest",
      cardId: id,
      requestId,
      by: "user",
      input: {
        action: "merge",
        pullRequest: c.pullRequests[0],
        expectedHeadSha: c.pullRequests[0]?.headSha,
      },
    });
  });
it.effect("separates two cards, ignores unrelated links, and rejects an ambiguous merge", () =>
  Effect.gen(function* () {
    const f = yield* make;
    const tools = yield* fakeTools(f, () => "分开验收");
    const owner = { role: "lead" as const, threadId, projectId, title: "Lead" };
    for (const id of ["a", "b"]) yield* f.store.create({ ...f.seed, id });
    yield* f.api.sync(threadId, ref, false, 1);
    const second = { ...ref, number: 4 };
    yield* f.api.sync(threadId, second, false, 2);
    yield* f.api.sync(threadId, { ...ref, number: 5 });
    yield* Effect.flip(f.api.before(threadId, { ...f.request, number: 5 }));
    yield* Effect.flip(f.api.before(threadId, { ...f.request, card: 2 }));
    for (const [id, card] of [
      ["a", 1],
      ["b", 2],
    ] as const) {
      const current = yield* f.store.get(id);
      yield* tools.update(owner, {
        card,
        expectedRevision: current.revision,
        size: "small",
        steps: [{ title: "合并", gate: "merge" }],
        qa: { verdict: "passed" },
      });
    }
    for (const [id, card, number, expectedHeadSha] of [
      ["a", 1, 2, "a"],
      ["b", 2, 4, "b"],
    ] as const) {
      const c = yield* f.store.get(id);
      expect(c.qa?.heads.map((h) => h.number)).toEqual([number]);
      expect(
        (yield* Effect.flip(
          f.api.before(threadId, { ...f.request, number, card, expectedHeadSha }),
        )).code,
      ).toBe("needs_answer");
      yield* click(f, id, "click" + id);
      yield* f.api.sync(threadId, { ...ref, number }, true);
      expect((yield* f.store.get(id)).stage).toBe("done");
      if (id === "a") expect((yield* f.store.get("b")).stage).toBe("active");
    }
    expect(f.actions.map((a) => a.number)).toEqual([2, 4]);
  }).pipe(Effect.provide(db)),
);
it.effect("only imports open created and stacked PRs", () =>
  Effect.gen(function* () {
    const f = yield* make;
    yield* f.init;
    let calls = 0;
    const read = f.ports.inspect;
    f.ports.inspect = (r) => {
      calls++;
      return read(r);
    };
    yield* f.api.sync(threadId, { ...ref, number: 3 }, true);
    yield* f.api.sync(threadId, { ...ref, number: 4 }, "closed");
    yield* f.api.sync(threadId, { ...ref, number: 5 }, false, undefined, "manual");
    yield* f.api.sync(threadId, { ...ref, number: 6 }, false, undefined, "agent");
    expect(calls).toBe(0);
    expect((yield* f.store.get("a")).pullRequests).toHaveLength(1);
  }).pipe(Effect.provide(db)),
);
it.effect.each(["done", "waiting"] as const)("only a user can restart a merge from %s", (stage) =>
  Effect.gen(function* () {
    const f = yield* make;
    yield* f.init;
    yield* f.store.change({ kind: "stop", input: { id: "a" } }, (s) => ({
      ...s,
      stage,
      ...(stage === "waiting" ? { waiting: { reason: "hold" as const, autoStart: false } } : {}),
    }));
    if (stage === "done") yield* Effect.flip(f.api.before(threadId, { ...f.request, number: 5 }));
    expect((yield* Effect.flip(f.api.before(threadId, f.request))).detail).toContain("重列 steps");
    yield* click(f);
    expect(f.actions).toHaveLength(1);
  }).pipe(Effect.provide(db)),
);
it.effect.each(["ready", "new head", "rework", "ask", "hold", "question", "cancel"] as const)(
  "rechecks a locally pending merge after %s",
  (scenario) =>
    Effect.gen(function* () {
      const f = yield* make;
      yield* f.init;
      f.change({ pending: true });
      yield* Effect.flip(f.api.before(threadId, f.request));
      expect((yield* f.confirm()).pullRequest?.state).toBe("merging");
      expect(f.actions).toEqual([]);
      const c = yield* f.store.get("a");
      if (scenario === "ask")
        yield* f.store.change({ kind: "setAsk", input: { id: "a" } }, (s, at) =>
          Model.setAsk(s, { gate: "merge" }, true, at),
        );
      if (scenario === "cancel")
        yield* f.store.change({ kind: "stop", input: { id: "a" } }, (s, at) =>
          Model.move(s, "drop", at),
        );
      if (scenario === "rework")
        yield* f.store.change({ kind: "rework", input: { id: "a" } }, Model.rework);
      if (scenario === "hold")
        yield* f.api.pr(c, {
          kind: "pullRequest",
          cardId: "a",
          requestId: "hold",
          input: { action: "hold", pullRequest: ref },
        });
      if (scenario === "question")
        yield* f.store.change({ kind: "ask", input: { id: "a" } }, (s, at) => ({
          ...s,
          ask: { id: "q", gate: "question", question: "下一步？", askedAt: at, options: [] },
        }));
      f.change(scenario === "new head" ? { sha: "next" } : {});
      yield* f.api.sync(threadId, ref);
      yield* f.api.sync(threadId, ref);
      expect(f.actions.map((a) => a.action)).toEqual(scenario === "ready" ? ["merge"] : []);
      if (scenario === "new head")
        expect((yield* f.store.get("a")).meta?.wake?.text).toContain("重新验收");
    }).pipe(Effect.provide(db)),
);
it.effect("keeps independent approvals for two pending PRs and never waits without auto", () =>
  Effect.gen(function* () {
    const f = yield* make;
    yield* f.init;
    const other = { ...ref, number: 4 };
    yield* f.api.sync(threadId, other);
    const tools = yield* fakeTools(f, () => "验收");
    yield* tools.update(
      { threadId, projectId, title: "Lead", role: "lead" },
      { card: 1, qa: { verdict: "passed" } },
    );
    f.change({ pending: true });
    for (const [number, expectedHeadSha] of [
      [2, "a"],
      [4, "b"],
    ] as const) {
      yield* Effect.flip(f.api.before(threadId, { ...f.request, number, expectedHeadSha }));
      const c = yield* f.store.get("a");
      yield* f.api.pr(c, {
        kind: "answer",
        cardId: "a",
        requestId: "yes" + number,
        input: { askId: c.ask?.id, optionId: "merge" },
      });
    }
    expect(f.actions).toHaveLength(0);
    f.change({});
    yield* f.api.sync(threadId, other);
    yield* f.api.sync(threadId, ref);
    expect(f.actions.map((a) => a.number)).toEqual([4, 2]);
    f.change({ pending: true });
    yield* Effect.flip(f.api.before(threadId, { ...f.request, auto: false }));
    yield* f.confirm();
    expect(f.actions.map((a) => a.action)).toEqual(["merge", "merge", "merge"]);
  }).pipe(Effect.provide(db)),
);
it.effect.each([true, false])(
  "finishes after one PR lands and one closes, closed first %s",
  (first) =>
    Effect.gen(function* () {
      const f = yield* make;
      yield* f.init;
      const old = { ...ref, number: 4 };
      yield* f.api.sync(threadId, old);
      if (first) yield* f.api.sync(threadId, old, "closed");
      yield* f.api.sync(threadId, ref, true);
      if (!first) {
        expect((yield* f.store.get("a")).meta?.wake?.text).toContain("#2 已合并，还差 #4");
        yield* f.api.sync(threadId, old, "closed");
      }
      expect((yield* f.store.get("a")).stage).toBe("done");
    }).pipe(Effect.provide(db)),
);
it.effect("ignores undispatched ideas and asks for QA when claiming a new PR or resuming", () =>
  Effect.gen(function* () {
    const f = yield* make;
    yield* f.store.create({ ...f.seed, id: "idea", stage: "idea" });
    expect(yield* f.api.before(threadId, f.request)).toBe(false);
    const tools = yield* fakeTools(f, () => "改一下");
    const auto = yield* tools.automatic({ threadId, projectId, title: "Lead", role: "lead" });
    expect(auto).toBeTruthy();
    const id = auto!.id;
    expect((yield* Effect.flip(f.api.before(threadId, f.request))).detail).toContain(
      "PR #2 刚记到卡上",
    );
    yield* f.store.change({ kind: "done", input: { id } }, (s) => ({ ...s, stage: "done" }));
    yield* Effect.flip(click(f, id));
    expect(f.messages.at(-1)).toContain("请先补验收再合");
    expect((yield* f.store.get(id)).stage).toBe("active");
  }).pipe(Effect.provide(db)),
);
it.effect("cancels externally enabled auto merge when manual confirmation is required", () =>
  Effect.gen(function* () {
    const f = yield* make;
    yield* f.init;
    f.change({ queued: true });
    const rpc = Cards.connection(
      f.store,
      {
        canMerge: true,
        lead: () => Effect.succeed({ projectId, title: "lead" }),
        projectTitle: () => Effect.succeed("Project"),
      },
      { cancelMerge: f.api.cancelMerge } as unknown as Cards.Executor,
    );
    yield* rpc[M.vibebossTaskCardsSetAsk]({
      id: "a",
      clientRequestId: "ask",
      target: { stepId: "s1" },
      ask: true,
      expectedRevision: (yield* f.store.get("a")).revision,
    });
    expect(f.actions.map((a) => a.action)).toEqual(["disable-auto-merge"]);
  }).pipe(Effect.provide(db)),
);
it.effect("accepts a new submission after eviction and reports actual host state", () =>
  Effect.gen(function* () {
    const f = yield* make;
    yield* f.init;
    yield* click(f);
    yield* click(f, "a", "again");
    expect(f.actions).toHaveLength(2);
    f.change({ state: "merged" });
    expect(yield* f.api.before(threadId, f.request)).toBe("merged");
  }).pipe(Effect.provide(db)),
);
it.effect("clears failure and reason when the user lands a PR elsewhere", () =>
  Effect.gen(function* () {
    const f = yield* make;
    yield* f.init;
    f.ports.run = () => error("unreachable", "timeout");
    yield* Effect.flip(click(f));
    yield* f.api.sync(threadId, ref, true);
    const c = yield* f.store.get("a");
    expect(c.ask).toBeNull();
    expect(c.reason).toBeFalsy();
  }).pipe(Effect.provide(db)),
);
it.effect("permits offline changes only when no merge may be pending", () =>
  Effect.gen(function* () {
    const f = yield* make;
    yield* f.init;
    f.ports.inspect = () => error("unreachable", "offline");
    const c = yield* f.store.get("a");
    yield* f.api.cancelMerge(c);
    yield* Effect.flip(
      f.api.cancelMerge({
        ...c,
        pullRequests: c.pullRequests.map((p) => ({ ...p, state: "merging" })),
      }),
    );
  }).pipe(Effect.provide(db)),
);

it.effect("uses the quoted Super Agent decision, reopens on feedback and guards the next PR", () =>
  Effect.gen(function* () {
    const f = yield* make;
    yield* f.init;
    let text = "合并吧";
    const api = yield* fakeTools(f, () => text);
    const me = { threadId: superId, projectId, role: "super" as const, title: "Inbox" };
    yield* Effect.flip(f.api.before(threadId, f.request));
    const askId = (yield* f.store.get("a")).ask!.id;
    yield* api.update(me, { card: 1, answer: { askId, text, quote: text, option: "merge" } });
    expect(f.actions.map((a) => a.number)).toEqual([2]);
    expect((yield* f.store.get("a")).meta?.sources?.at(-1)?.messageId).toBe(text);
    yield* f.api.sync(threadId, ref, true);
    expect((yield* f.store.get("a")).stage).toBe("done");
    const done = yield* f.store.get("a");
    text = "为什么用这个库？";
    yield* api.update(me, { card: 1, tell: text });
    expect(yield* f.store.get("a")).toEqual(done);
    expect(f.messages.at(-1)).toContain("这张卡已完成，要改就先重列步骤");
    text = "再改一下";
    yield* api.update(me, { card: 1, tell: "换个库", rework: true });
    const c = yield* f.store.get("a");
    expect(c).toMatchObject({
      stage: "active",
      reworking: true,
      qa: null,
      report: null,
      reworkCount: 1,
    });
    const request = { ...f.request, number: 3, expectedHeadSha: "b" };
    expect((yield* Effect.flip(f.api.before(threadId, request))).detail).toContain("QA");
    yield* api.update({ ...me, role: "lead", threadId }, { card: 1, qa: { verdict: "passed" } });
    yield* Effect.flip(f.api.before(threadId, request));
    text = "先别合并";
    yield* api.update(me, {
      card: 1,
      answer: { askId: (yield* f.store.get("a")).ask!.id, text, quote: text, option: "hold" },
    });
    const held = yield* f.store.get("a");
    expect(held.waiting?.gate).toBe("merge");
    expect(Model.needsAnswer(held, "merge")).toBe(true);
    expect(f.actions).toHaveLength(1);
  }).pipe(Effect.provide(db)),
);
