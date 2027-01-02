import { it, expect } from "@effect/vitest";
import * as Cards from "./TaskCards.ts";
import { TASK_CARD_METHODS as M } from "@t3tools/contracts/vibebossTaskCards";
import * as Tools from "./TaskCardTools.ts";
import { EnvironmentId, ProjectId, ThreadId, MessageId } from "@t3tools/contracts/baseSchemas";
import type { PullRequestActionInput } from "@t3tools/contracts/pullRequest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import * as Progress from "./TaskCardProgress.ts";
import { ensureVibeBossSchema } from "../VibeBossSchema.ts";
import * as Store from "./TaskCardStore.ts";
import * as Model from "./TaskCardModel.ts";
import * as Merge from "./TaskCardMerge.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { ServerConfig } from "../../config.ts";
import { hostHere } from "../superAgent/CardNotices.testkit.ts";
import { threadId as hostThread } from "../superAgent/Identity.ts";
import * as Actions from "./TaskCardActions.ts";
import * as Memory from "../ProjectMemory.ts";
import * as Files from "./TaskCardFiles.ts";
import { error } from "./TaskCardActions.ts";
const db = NodeSqliteClient.layer({ filename: ":memory:" });
const threadId = ThreadId.make("main"),
  projectId = ProjectId.make("test");
const ref = { host: "github.com", repository: "org/sample", number: 2, projectId };
const build = Effect.fnUntraced(function* (automatic = false) {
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
  const api = Merge.make(store, ports, automatic);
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
        commits: Model.currentHeads(s).map((h) => h.headSha),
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
const make = build();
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
          commits: Model.currentHeads(s).map((h) => h.headSha),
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
          commits: Model.currentHeads(s).map((h) => h.headSha),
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
      const sent: Actions.Message[] = [];
      const io: Actions.Ports = {
        environmentId: env,
        projects: Effect.succeed([]),
        origin: () => Effect.succeed({ messages: [] }),
        prepare: () => Effect.die("unexpected"),
        record: () => Effect.void,
        stop: () => Effect.void,
        send: (m) =>
          Effect.sync(() => {
            sent.push(m);
          }),
        pr: (c, op) => f.api.pr(c, op),
      };
      const ops = yield* Actions.make(f.store, io);
      yield* hostHere(f.store, io, ops);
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
      expect(
        sent.filter((m) => m.threadId === hostThread && m.text.includes("已完成")),
      ).toHaveLength(1);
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
const fakeTools = (f: Effect.Success<typeof make>, current: () => string, refresh = false) =>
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
      prepare: () => Effect.die("unexpected"),
      stop: () => Effect.void,
      record: () => Effect.void,
      pr: f.api.pr,
      cancelMerge: f.api.cancelMerge,
      settlePending: f.api.settlePending,
      ...(refresh
        ? {
            refresh: (id: ThreadId) =>
              f.api.sync(id, ref, false, undefined, "created", false).pipe(Effect.asVoid),
          }
        : {}),
    };
    const ops = yield* Actions.make(f.store, io);
    return { ...Tools.make(f.store, ops, io), ops };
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
        qa: { planVersion: 1, verdict: "passed", commits: [id === "a" ? "a" : "b"] },
      });
    }
    for (const [id, card, number, expectedHeadSha] of [
      ["a", 1, 2, "a"],
      ["b", 2, 4, "b"],
    ] as const) {
      const c = yield* f.store.get(id);
      expect(c.qa?.commits).toEqual([expectedHeadSha]);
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
it.effect("a check sent to be fixed fails again only after it ran again or a commit arrived", () =>
  Effect.gen(function* () {
    const f = yield* make;
    yield* f.init;
    const status = (input: Parameters<typeof f.change>[0]) =>
      Effect.sync(() => f.change(input)).pipe(
        Effect.andThen(f.api.sync(threadId, ref)),
        Effect.andThen(f.store.get("a")),
        Effect.map((c) => Model.toCard(c).status),
      );
    const fix = (requestId: string) =>
      Effect.flatMap(f.store.get("a"), (c) =>
        f.api.pr(c, {
          kind: "pullRequest",
          cardId: "a",
          requestId,
          input: { action: "fix", pullRequest: ref },
        }),
      );
    expect(yield* status({ failure: true })).toBe("error");
    expect((yield* fix("fix-1")).status).toBe("running");
    expect(yield* status({ failure: true })).toBe("running");
    expect(yield* status({ pending: true })).toBe("running");
    expect(yield* status({ failure: true })).toBe("error");
    yield* fix("fix-2");
    expect(yield* status({ failure: true, sha: "next" })).toBe("error");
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
it.effect.each([false, true])(
  "keeps independent approvals for two PRs, checks complete during the second question: %s",
  (early) =>
    Effect.gen(function* () {
      const f = yield* make;
      yield* f.init;
      const other = { ...ref, number: 4 };
      yield* f.api.sync(threadId, other);
      const tools = yield* fakeTools(f, () => "验收");
      yield* tools.update(
        { threadId, projectId, title: "Lead", role: "lead" },
        { card: 1, qa: { planVersion: 1, verdict: "passed", commits: ["a", "b"] } },
      );
      f.change({ pending: true });
      for (const [number, expectedHeadSha] of [
        [2, "a"],
        [4, "b"],
      ] as const) {
        yield* Effect.flip(f.api.before(threadId, { ...f.request, number, expectedHeadSha }));
        if (number === 4 && early) {
          f.change({});
          const previous = f.notifications.length;
          yield* f.api.sync(threadId, ref);
          expect(f.actions).toEqual([]);
          expect(f.notifications).toHaveLength(previous);
        }
        const c = yield* f.store.get("a");
        yield* f.api.pr(c, {
          kind: "answer",
          cardId: "a",
          requestId: "yes" + number,
          input: { askId: c.ask?.id, optionId: "merge" },
        });
      }
      expect(f.actions).toHaveLength(early ? 1 : 0);
      f.change({});
      if (!early) yield* f.api.sync(threadId, other);
      expect(f.actions.map((a) => a.number)).toEqual([4]);
      yield* f.api.sync(threadId, other, true);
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
    expect((yield* Effect.flip(f.api.before(threadId, f.request))).detail).toContain("QA");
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
    const asked = yield* f.store.get("a");
    expect(asked.meta?.sources?.at(-1)?.messageId).toBe(text);
    expect(asked.meta?.sources?.slice(0, -1)).toEqual(done.meta?.sources);
    expect(asked).toEqual({
      ...done,
      revision: done.revision + 1,
      updatedAt: asked.updatedAt,
      meta: { ...done.meta, sources: asked.meta?.sources },
    });
    yield* api.update(me, { card: 1, tell: text });
    expect(yield* f.store.get("a")).toEqual(asked);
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
    yield* api.update(
      { ...me, role: "lead", threadId },
      { card: 1, qa: { planVersion: c.planVersion, verdict: "passed", commits: ["b"] } },
    );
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

const lead = { threadId, projectId, title: "Lead", role: "lead" as const };
const inbox = { ...lead, threadId: superId, role: "super" as const };
const waitForChecks = Effect.gen(function* () {
  const f = yield* build(true);
  yield* f.init;
  f.change({ pending: true });
  const tools = yield* fakeTools(f, () => "合之前再改一下", true);
  yield* f.api.before(threadId, f.request);
  const c = yield* f.store.get("a");
  expect(waiting(c)).toHaveLength(1);
  return { ...f, tools, c };
});
it.effect("QA records the tested commit, even if a newer one is already on the PR", () =>
  Effect.gen(function* () {
    const f = yield* build(true);
    yield* f.init;
    const tools = yield* fakeTools(f, () => "检查", true);
    f.change({ sha: "bbbbbbbcccc" });
    yield* tools.update(lead, { qa: { planVersion: 1, verdict: "passed", commits: ["aaaaaaa"] } });
    expect((yield* Effect.flip(click(f))).detail).toContain("QA");
    expect(f.actions).toEqual([]);
    expect(Model.toCard(yield* f.store.get("a")).statusLine).toContain("QA");
    expect(
      (yield* Effect.flip(tools.update(lead, { qa: { planVersion: 1, verdict: "passed" } })))
        .detail,
    ).toContain("qa.commits");
  }).pipe(Effect.provide(db)),
);
it.effect("accepts a short commit verified before creating the PR", () =>
  Effect.gen(function* () {
    const f = yield* build(true);
    yield* f.store.create({ ...f.seed, id: "a" });
    const tools = yield* fakeTools(f, () => "已验");
    yield* tools.update(lead, { qa: { planVersion: 1, verdict: "passed", commits: ["abcdef1"] } });
    f.change({ sha: "abcdef123456" });
    yield* Effect.result(f.api.before(threadId, { ...f.request, expectedHeadSha: "abcdef1" }));
    if ((yield* f.store.get("a")).ask) yield* f.confirm();
    expect(f.actions.map((a) => a.expectedHeadSha)).toEqual(["abcdef123456"]);
  }).pipe(Effect.provide(db)),
);
it.effect.each(["failed", "needsUser", "revoke"] as const)(
  "saves %s before settling a green PR",
  (verdict) =>
    Effect.gen(function* () {
      const f = yield* waitForChecks;
      f.change({});
      yield* f.tools.update(lead, {
        qa: { planVersion: 1, verdict: verdict === "revoke" ? "passed" : verdict, commits: ["a"] },
        ...(verdict === "revoke" ? { revoke: ["merge" as const] } : {}),
      });
      yield* f.api.sync(threadId, ref);
      expect(f.actions).toEqual([]);
      const c = yield* f.store.get("a");
      if (verdict === "needsUser") {
        expect(c.ask?.gate).toBe("check");
        expect(waiting(c)).toHaveLength(1);
      } else {
        expect(waiting(c).length).toBe(0);
        if (verdict === "failed") expect(c.meta?.wake?.text).toContain("QA");
      }
    }).pipe(Effect.provide(db)),
);
it.effect(
  "keeps ordinary questions intact and invalidates the active merge only on explicit rework",
  () =>
    Effect.gen(function* () {
      const f = yield* waitForChecks;
      yield* f.tools.update(inbox, { tell: "还好吗" });
      const c = yield* f.store.get("a");
      expect(c).toEqual(f.c);
      yield* f.tools.update(inbox, { tell: "合之前再改一下", rework: true });
      const updated = yield* f.store.get("a");
      expect(updated).toMatchObject({ qa: null, steps: c.steps, reworkCount: c.reworkCount + 1 });
      expect(updated.meta?.merges).toBeUndefined();
      f.change({});
      yield* f.api.sync(threadId, ref);
      expect(f.actions).toEqual([]);
    }).pipe(Effect.provide(db)),
);
it.effect("discards the prior request when the owner replans and passes QA in one edit", () =>
  Effect.gen(function* () {
    const f = yield* waitForChecks;
    f.change({});
    yield* f.tools.update(lead, {
      expectedRevision: f.c.revision,
      size: "small",
      steps: [{ id: "s1", title: "合并", gate: "merge" }],
      qa: { planVersion: f.c.planVersion + 1, verdict: "passed", commits: ["a"] },
    });
    f.change({});
    yield* f.api.sync(threadId, ref);
    expect(f.actions).toEqual([]);
    expect(Model.toCard(yield* f.store.get("a")).activity).toBeUndefined();
    yield* click(f);
    expect(f.actions).toHaveLength(1);
  }).pipe(Effect.provide(db)),
);
it.effect.each([false, true])("rechecks a green PR after answering, reopen database %s", (reopen) =>
  Effect.gen(function* () {
    const path = (yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped()) + "/cards.db";
    const sqlite = () => NodeSqliteClient.layer({ filename: path });
    const prepare = Effect.gen(function* () {
      const f = yield* waitForChecks;
      yield* f.tools.update(lead, { ask: { question: "哪个？" } });
      f.change({});
      yield* f.api.sync(threadId, ref);
      expect(f.actions).toEqual([]);
      return f;
    });
    const answer = (f: Effect.Success<typeof make>) =>
      Effect.gen(function* () {
        const { ops } = yield* fakeTools(f, () => "答复");
        if (reopen) yield* ops.recover(yield* f.store.recover());
        expect(f.actions).toEqual([]);
        const c = yield* f.store.get("a");
        yield* ops.card({
          kind: "answer",
          cardId: "a",
          requestId: "answer",
          input: { askId: c.ask?.id, text: "第一个" },
        });
        expect(f.actions).toHaveLength(1);
        yield* f.api.sync(threadId, ref);
        expect(f.actions).toHaveLength(1);
      });
    if (reopen) yield* prepare.pipe(Effect.provide(sqlite()));
    yield* (reopen ? build(true) : prepare).pipe(Effect.flatMap(answer), Effect.provide(sqlite()));
  }).pipe(Effect.provide(NodeServices.layer)),
);
it.effect("clears a changed stack and delivers one explanation to the lead", () =>
  Effect.gen(function* () {
    const f = yield* build(true);
    yield* f.init;
    const { update, ops } = yield* fakeTools(f, () => "验收");
    yield* f.api.sync(threadId, { ...ref, number: 1 });
    yield* update(lead, { qa: { planVersion: 1, verdict: "passed", commits: ["a", "b"] } });
    f.change({ pending: true });
    yield* f.api.before(threadId, { ...f.request, numbers: [1, 2], stackNumber: 4 });
    f.change({});
    f.ports.layers = () => Effect.succeed({ numbers: [3, 1, 2], stackNumber: 4 });
    yield* f.api.sync(threadId, ref);
    yield* f.api.sync(threadId, ref);
    const flow = Progress.make(f.store, ops, () => Effect.succeed({}));
    yield* flow.check(threadId);
    yield* flow.check(threadId);
    const c = Model.toCard(yield* f.store.get("a"));
    expect(c.statusLine).toContain("范围");
    expect(c.activity).toBeUndefined();
    expect(c.pullRequests.every((p) => p.state !== "merging")).toBe(true);
    expect(f.messages).toEqual([expect.stringContaining("范围")]);
    expect(f.actions).toEqual([]);
  }).pipe(Effect.provide(db)),
);
it.effect.each(["recall", "large"] as const)("rejects an old approval after %s", (change) =>
  Effect.gen(function* () {
    const f = yield* make;
    yield* f.init;
    const quote = "做完就合并";
    const tools = yield* fakeTools(f, () => quote);
    const allow = () =>
      tools.update(inbox, { card: 1, allow: [{ gate: "merge", quote, standing: true }] });
    yield* allow();
    yield* TestClock.adjust("2 seconds");
    if (change === "recall") {
      yield* tools.ops.card({
        kind: "recall",
        requestId: "back",
        cardId: "a",
        input: { to: "recall" },
      });
      yield* tools.ops.dispatch(yield* f.store.get("a"), "again");
    } else
      yield* tools.update(lead, {
        card: 1,
        expectedRevision: (yield* f.store.get("a")).revision,
        size: "large",
      });
    expect((yield* Effect.flip(allow())).code).toBe("forbidden");
    const revoked = (yield* f.store.get("a")).meta?.revokedAt;
    expect(revoked?.ship).toBe(revoked?.merge);
  }).pipe(Effect.provide(db)),
);
it.effect.each(["manual", "pending"] as const)(
  "rechecks after member progress during %s merge",
  (mode) =>
    Effect.gen(function* () {
      const f = yield* build(true);
      yield* f.init;
      const tools = yield* fakeTools(f, () => "检查");
      yield* tools.attach(
        lead,
        { step: "s1" },
        { taskId: "one", threadId: ThreadId.make("child") },
      );
      if (mode === "pending") {
        f.change({ pending: true });
        yield* f.api.before(threadId, f.request);
        f.change({});
      }
      const inspect = f.ports.inspect;
      let calls = 0;
      f.ports.inspect = (r) =>
        Effect.gen(function* () {
          if (++calls <= 3) {
            yield* f.store.change({ kind: "role", input: { id: "a" } }, (s) => ({
              ...s,
              roles: s.roles.map((role) => ({ ...role, planDone: 1, planTotal: 4 })),
            }));
          }
          return yield* inspect(r);
        });
      if (mode === "manual") yield* click(f);
      else yield* f.api.settlePending(yield* f.store.get("a"));
      expect(calls).toBe(4);
      yield* f.api.sync(threadId, ref);
      expect((yield* f.store.get("a")).roles[0]?.planDone).toBe(1);
      expect(f.actions).toHaveLength(1);
    }).pipe(Effect.provide(db)),
);
it.effect.each(["old quote", "new quote", "new message", "message with rework"])(
  "retries a refused merge only on a newer quoted answer: %s",
  (scenario) =>
    Effect.gen(function* () {
      const f = yield* build(true);
      yield* f.init;
      const words = scenario.endsWith("quote") ? "再试一次" : "先改一下再合";
      const tools = yield* fakeTools(f, () => words);
      if (scenario === "old quote") yield* TestClock.adjust("10 seconds");
      const run = f.ports.run;
      f.ports.run = (i) => run(i).pipe(Effect.andThen(error("failed", "refused")));
      yield* Effect.flip(f.api.before(threadId, f.request));
      f.ports.run = run;
      const askId = (yield* f.store.get("a")).ask!.id;
      yield* Effect.result(
        tools.update(inbox, {
          card: 1,
          answer: {
            askId,
            text: "重试",
            option: "retry",
            ...(scenario.endsWith("quote") ? { quote: words } : {}),
          },
          ...(scenario.endsWith("quote") ? {} : { tell: words }),
          ...(scenario === "message with rework" ? { rework: true } : {}),
        }),
      );
      expect(f.actions).toHaveLength(scenario === "new quote" ? 2 : 1);
    }).pipe(Effect.provide(db)),
);
it.effect.each(["hold", "ask", "ask offline", "rework"])(
  "takes a queued merge off the host before the card moves on: %s",
  (scenario) =>
    Effect.gen(function* () {
      const f = yield* build(true);
      yield* f.init;
      const tools = yield* fakeTools(f, () => "改一下", true);
      const rpc = Cards.connection(
        f.store,
        {
          canMerge: true,
          projectTitle: () => Effect.succeed("Test"),
          lead: () => Effect.succeed({ projectId, title: "Lead" }),
        },
        tools.ops,
      );
      let queued = false,
        online = true;
      const inspect = f.ports.inspect;
      f.ports.inspect = (r) =>
        online
          ? inspect(r).pipe(Effect.map((p) => ({ ...p, autoMergeEnabled: queued })))
          : error("unreachable", "offline");
      f.ports.run = (i) =>
        Effect.sync(() => {
          queued = i.action === "merge";
          return undefined;
        });
      yield* f.api.before(threadId, f.request);
      const settle = f.store.get("a").pipe(Effect.flatMap((c) => f.api.settlePending(c)));
      if (scenario !== "ask offline") yield* settle;
      online = scenario !== "ask offline";
      const input = {
        id: "a",
        expectedRevision: (yield* f.store.get("a")).revision,
        clientRequestId: "stop",
      };
      const moves = {
        hold: Effect.asVoid(
          rpc[M.vibebossTaskCardsPullRequest]({ ...input, action: "hold", pullRequest: ref }),
        ),
        rework: Effect.asVoid(tools.update(inbox, { card: 1, tell: "改一下", rework: true })),
        ask: Effect.asVoid(
          rpc[M.vibebossTaskCardsSetAsk]({ ...input, target: { gate: "merge" }, ask: true }),
        ),
      };
      const result = yield* Effect.result(
        Effect.gen(function* () {
          if (scenario === "hold") return yield* moves.hold;
          if (scenario === "rework") return yield* moves.rework;
          yield* moves.ask;
        }),
      );
      online = true;
      yield* settle;
      const c = yield* f.store.get("a");
      // Offline nothing changes: the card keeps following what the host still has.
      expect(result._tag).toBe(scenario === "ask offline" ? "Failure" : "Success");
      expect(queued).toBe(scenario === "ask offline");
      expect(c.meta?.merges?.map((q) => q.state) ?? []).toEqual(queued ? ["sent"] : []);
      expect(c.pullRequests[0]?.state).toBe(queued ? "merging" : "open");
    }).pipe(Effect.provide(db)),
);
it.effect.each(["replayed", "from an older card"])(
  "leaves a merge approved later alone when asking first is %s",
  (scenario) =>
    Effect.gen(function* () {
      const f = yield* build(true);
      yield* f.init;
      const tools = yield* fakeTools(f, () => "开始");
      const rpc = Cards.connection(
        f.store,
        {
          canMerge: true,
          projectTitle: () => Effect.succeed("Test"),
          lead: () => Effect.succeed({ projectId, title: "Lead" }),
        },
        tools.ops,
      );
      let queued = false;
      const inspect = f.ports.inspect;
      f.ports.inspect = (r) =>
        inspect(r).pipe(Effect.map((p) => ({ ...p, autoMergeEnabled: queued })));
      f.ports.run = (i) =>
        Effect.sync(() => {
          queued = i.action === "merge";
          return undefined;
        });
      const ask = rpc[M.vibebossTaskCardsSetAsk]({
        id: "a",
        expectedRevision: (yield* f.store.get("a")).revision,
        clientRequestId: "ask",
        target: { stepId: "s1" },
        ask: true,
      });
      if (scenario === "replayed") yield* ask;
      yield* click(f);
      expect(queued).toBe(true);
      yield* Effect.result(ask);
      expect(queued).toBe(true);
      expect((yield* f.store.get("a")).meta?.merges?.map((q) => q.state)).toEqual(["sent"]);
    }).pipe(Effect.provide(db)),
);
it.effect.each(["rework", "drop"])(
  "an agent's %s takes a merge off the host once, however often it arrives",
  (scenario) =>
    Effect.gen(function* () {
      const f = yield* build(true);
      yield* f.init;
      const tools = yield* fakeTools(f, () => "先改一下再合");
      let queued = false;
      const inspect = f.ports.inspect;
      f.ports.inspect = (r) =>
        inspect(r).pipe(Effect.map((p) => ({ ...p, autoMergeEnabled: queued })));
      f.ports.run = (i) =>
        Effect.sync(() => {
          queued = i.action === "merge";
          return undefined;
        });
      const approve = Effect.gen(function* () {
        yield* click(f, "a", "click-" + (yield* f.store.get("a")).revision);
        yield* f.api.settlePending(yield* f.store.get("a"));
        expect(queued).toBe(true);
      });
      const again =
        scenario === "rework"
          ? tools.update(inbox, {
              card: 1,
              clientRequestId: "once",
              tell: "先改一下再合",
              rework: true,
            })
          : tools.update(lead, { card: 1, clientRequestId: "once", state: "dropped" });
      const qa = (yield* f.store.get("a")).qa!;
      yield* approve;
      yield* again;
      expect(queued).toBe(false);
      expect((yield* f.store.get("a")).pullRequests[0]?.state).toBe("open");
      yield* f.store.change({ kind: "back", input: { id: "a" } }, (s) => ({
        ...s,
        stage: "active",
        finishedAt: null,
        reworking: false,
        qa: { ...qa, planVersion: s.planVersion },
      }));
      yield* approve;
      yield* again;
      expect(queued).toBe(true);
    }).pipe(Effect.provide(db)),
);
it.effect.each(["可以，合吧", "行，合并", "ok 就这样合"])("honors quoted approval %s", (text) =>
  Effect.gen(function* () {
    const f = yield* build(true);
    yield* f.init;
    const tools = yield* fakeTools(f, () => text);
    yield* tools.update(lead, { revoke: ["merge"] });
    yield* Effect.flip(f.api.before(threadId, f.request));
    const askId = (yield* f.store.get("a")).ask!.id;
    yield* tools.update(inbox, { card: 1, answer: { askId, text, quote: text, option: "merge" } });
    expect(f.actions.map((a) => a.number)).toEqual([2]);
  }).pipe(Effect.provide(db)),
);
it.effect.each([
  "unchanged",
  "checks failed",
  "base changed",
  "new head",
  "rework button",
  "revoke",
  "confirmation",
  "hold",
  "cancel",
  "resize",
  "offline",
  "restart",
  "edit",
] as const)("resolves an automatic wait once after %s", (scenario) =>
  Effect.gen(function* () {
    const f = yield* waitForChecks;
    const { ops } = f.tools;
    switch (scenario) {
      case "checks failed":
        f.change({ failure: true });
        yield* f.api.sync(threadId, ref);
        expect(Model.toCard(yield* f.store.get("a")).statusLine).toContain(
          "检查没过，已停止等待，修好后重新发起合并",
        );
        break;
      case "rework button":
        yield* ops.card({
          kind: "rework",
          cardId: "a",
          requestId: "rework",
          input: { text: "加功能" },
        });
        break;
      case "revoke":
        yield* f.tools.update(inbox, { card: 1, revoke: ["merge"] });
        break;
      case "confirmation":
        yield* Cards.connection(
          f.store,
          {
            canMerge: true,
            projectTitle: () => Effect.succeed("Test"),
            lead: () => Effect.succeed({ projectId, title: "Lead" }),
          },
          ops,
        )[M.vibebossTaskCardsSetAsk]({
          id: "a",
          expectedRevision: f.c.revision,
          clientRequestId: "ask",
          target: { gate: "merge" },
          ask: true,
        });
        break;
      case "hold":
        yield* ops.card({
          kind: "pullRequest",
          cardId: "a",
          requestId: "hold",
          input: { action: "hold", pullRequest: ref },
        });
        break;
      case "cancel":
        yield* ops.card({ kind: "drop", cardId: "a", requestId: "drop", input: { to: "drop" } });
        break;
      case "resize":
        yield* f.tools.update(lead, { card: 1, size: "large", expectedRevision: f.c.revision });
        break;
      case "offline": {
        const inspect = f.ports.inspect;
        f.ports.inspect = () => error("unreachable", "offline");
        yield* f.api.settlePending(f.c);
        expect(waiting(yield* f.store.get("a"))).toHaveLength(1);
        f.ports.inspect = inspect;
        break;
      }
    }
    expect(f.actions).toEqual([]);
    f.change(
      scenario === "base changed"
        ? { base: "release" }
        : scenario === "new head"
          ? { sha: "next" }
          : {},
    );
    if (scenario === "restart") yield* ops.recover(yield* f.store.recover());
    if (scenario === "edit")
      yield* f.tools.update(lead, { qa: { planVersion: 1, verdict: "passed", commits: ["a"] } });
    if (scenario === "restart" || scenario === "edit") expect(f.actions).toHaveLength(1);
    yield* Effect.all([f.api.sync(threadId, ref), f.api.sync(threadId, ref)], { concurrency: 2 });
    const c = yield* f.store.get("a");
    expect(waiting(c).length).toBe(0);
    expect(f.actions).toHaveLength(
      ["unchanged", "offline", "restart", "edit"].includes(scenario) ? 1 : 0,
    );
  }).pipe(Effect.provide(db)),
);
it.effect(
  "refreshes the confirmed result without replaying the merge when progress changes in flight",
  () =>
    Effect.gen(function* () {
      const f = yield* make;
      yield* f.init;
      const run = f.ports.run;
      f.change({ timeout: true });
      f.ports.run = (i) =>
        run(i).pipe(
          Effect.tapError(() =>
            f.store.change({ kind: "role", input: { id: "a" } }, (s) => ({
              ...s,
              roles: [{ name: "QA", state: "done", planDone: 4, planTotal: 4 }],
            })),
          ),
        );
      const c = yield* click(f);
      expect(f.actions).toHaveLength(1);
      expect(c.pullRequest?.state).toBe("merged");
      expect(c.roles[0]?.planDone).toBe(4);
    }).pipe(Effect.provide(db)),
);

it.effect.each(["rework", "button", "replan", "progress"] as const)(
  "checks the QA assignment version on the same commit after %s",
  (change) =>
    Effect.gen(function* () {
      const f = yield* build(true);
      yield* f.init;
      const tools = yield* fakeTools(f, () => "先改一下再合", true);
      const old = yield* f.store.change({ kind: "reset", input: { id: "a" } }, (s) => ({
        ...s,
        qa: null,
      }));
      const report = (planVersion: number) =>
        tools.update(lead, {
          card: 1,
          expectedRevision: old.revision,
          qa: { planVersion, verdict: "passed", commits: ["a"] },
        });
      if (change === "rework")
        yield* tools.update(inbox, { card: 1, tell: "先改一下再合", rework: true });
      if (change === "button")
        yield* tools.ops.card({
          kind: "rework",
          cardId: "a",
          requestId: "redo",
          input: { text: "修改" },
        });
      if (change === "replan")
        yield* tools.update(lead, {
          expectedRevision: old.revision,
          size: "small",
          steps: [{ id: "s1", title: "合到主分支", gate: "merge" }],
        });
      if (change === "progress")
        yield* f.store.change({ kind: "role", input: { id: "a" } }, (s) => ({
          ...s,
          roles: [{ name: "QA", state: "done", planDone: 4, planTotal: 4 }],
        }));
      const current = yield* f.store.get("a");
      expect(current.revision).toBeGreaterThan(old.revision);
      if (change !== "progress") {
        expect((yield* Effect.flip(report(old.planVersion))).detail).toContain(
          "方案已改或要返工，请重新验收",
        );
        expect(current.planVersion).toBe(old.planVersion + 1);
        expect((yield* f.store.get("a")).qa).toBeNull();
        yield* Effect.flip(f.api.before(threadId, f.request));
        expect(f.actions).toEqual([]);
      } else expect(current.planVersion).toBe(old.planVersion);
      yield* report(current.planVersion);
      yield* click(f);
      expect(f.actions).toHaveLength(1);
    }).pipe(Effect.provide(db)),
);

it.effect.each(["merged", "queued", "open", "offline"] as const)(
  "reconciles a lost merge response after reopening SQLite when the host is %s",
  (outcome) =>
    Effect.gen(function* () {
      const path = (yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped()) + "/cards.db";
      const sqlite = () => NodeSqliteClient.layer({ filename: path });
      const sent: PullRequestActionInput[] = [];
      yield* Effect.gen(function* () {
        const f = yield* waitForChecks;
        f.change({});
        f.ports.run = (i) =>
          Effect.gen(function* () {
            sent.push(i);
            f.ports.inspect = () => error("unreachable", "offline");
            return yield* error("unreachable", "timeout");
          });
        yield* f.api.sync(threadId, ref);
        expect(sentId(yield* f.store.get("a"))).toBeTruthy();
      }).pipe(Effect.provide(sqlite()));
      yield* Effect.gen(function* () {
        const f = yield* build(true);
        const { ops } = yield* fakeTools(f, () => "重试");
        f.change({ state: outcome === "merged" ? "merged" : "open", queued: outcome === "queued" });
        const inspect = f.ports.inspect;
        let reads = 0;
        f.ports.inspect = (r) => {
          reads++;
          return outcome === "offline" ? error("unreachable", "offline") : inspect(r);
        };
        yield* ops.recover(yield* f.store.recover());
        expect(reads).toBeGreaterThan(0);
        const c = yield* f.store.get("a");
        if (outcome === "merged") {
          expect(c.stage).toBe("done");
          expect(c.meta?.merges).toBeUndefined();
        } else if (outcome === "open") {
          expect(c.meta?.merges).toBeUndefined();
          expect(c.pullRequests[0]?.state).toBe("open");
          expect(Model.toCard(c).statusLine).toContain("合并请求没有送到，请重新发起");
          const flow = Progress.make(f.store, ops, () => Effect.succeed({}));
          yield* flow.check(threadId);
          yield* f.api.sync(threadId, ref);
          yield* flow.check(threadId);
          expect(f.messages).toEqual([expect.stringContaining("合并请求没有送到，请重新发起")]);
        } else {
          expect(sentId(c)).toBeTruthy();
          expect(Model.toCard(c).pullRequests[0]?.state).toBe("merging");
          yield* Effect.result(f.api.before(threadId, f.request));
          yield* Effect.result(click(f));
          expect(sentId(yield* f.store.get("a"))).toBe(sentId(c));
        }
        expect([...sent, ...f.actions].map((i) => i.action)).toEqual(["merge"]);
      }).pipe(Effect.provide(sqlite()));
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("discards failed checks before the outstanding question can be answered", () =>
  Effect.gen(function* () {
    const f = yield* waitForChecks;
    yield* f.tools.update(lead, { ask: { question: "哪个？" } });
    const ask = (yield* f.store.get("a")).ask;
    f.change({ failure: true });
    yield* f.api.sync(threadId, ref);
    const c = yield* f.store.get("a");
    expect(c.ask).toEqual(ask);
    expect(c.reason).toContain("检查没过，已停止等待");
    expect(waiting(c)).toHaveLength(0);
    f.change({});
    yield* f.api.sync(threadId, ref);
    yield* f.tools.ops.card({
      kind: "answer",
      cardId: "a",
      requestId: "answer",
      input: { askId: ask!.id, text: "第一个" },
    });
    yield* f.api.sync(threadId, ref);
    expect(f.actions).toEqual([]);
  }).pipe(Effect.provide(db)),
);

it.effect(
  "uses scheduled PR sweeps to reconcile a lost click once, even before the outbox recovers",
  () =>
    Effect.gen(function* () {
      const f = yield* make;
      yield* f.init;
      const { ops } = yield* fakeTools(f, () => "合并");
      const inspect = f.ports.inspect;
      const run = f.ports.run;
      f.ports.run = (i) =>
        run(i).pipe(
          Effect.flatMap(() => {
            f.ports.inspect = () => error("unreachable", "offline");
            return error("unreachable", "timeout");
          }),
        );
      const op = {
        kind: "pullRequest",
        cardId: "a",
        requestId: "lost-click",
        by: "user" as const,
        input: { action: "merge", pullRequest: ref, expectedHeadSha: "a" },
      };
      yield* f.store.begin(op);
      yield* Effect.flip(ops.card(op));
      const submitted = sentId(yield* f.store.get("a"));
      expect(submitted).toBe(op.requestId);
      yield* sweep(f);
      f.ports.run = run;
      f.ports.inspect = inspect;
      yield* f.api.sync(threadId, { ...ref, number: 4 }, false, undefined, "created");
      expect(sentId(yield* f.store.get("a"))).toBe(submitted);
      f.change({ queued: true });
      yield* sweep(f);
      yield* f.api.before(threadId, f.request);
      yield* click(f);
      expect(sentId(yield* f.store.get("a"))).toBe(submitted);
      f.change({});
      yield* sweep(f);
      expect((yield* f.store.get("a")).reason).toContain("合并请求没有送到，请重新发起");
      yield* ops.recover(yield* f.store.recover());
      expect(f.actions).toHaveLength(1);
      expect((yield* f.store.recover()).operations).toEqual([]);
    }).pipe(Effect.provide(db)),
);

const twoPrs = Effect.gen(function* () {
  const f = yield* build(true);
  yield* f.init;
  const other = { ...ref, number: 1 };
  yield* f.api.sync(threadId, other);
  const tools = yield* fakeTools(f, () => "以后直接上线");
  yield* tools.update(lead, { qa: { planVersion: 1, verdict: "passed", commits: ["a", "b"] } });
  yield* tools.update(inbox, {
    card: 1,
    allow: [{ gate: "ship", standing: true, quote: "以后直接上线" }],
  });
  return { ...f, other, tools };
});
const requests = (c: Model.State) => c.meta?.merges ?? [];
const sentId = (c: Model.State) => requests(c).find((q) => q.state === "sent")?.id;
const waiting = (c: Model.State) => requests(c).filter((q) => q.state === "waiting");
const sweep = (f: Effect.Success<typeof make>) =>
  f.store.get("a").pipe(Effect.flatMap((c) => f.api.settlePending(c)));
const walks = [
  "green",
  "red",
  "push",
  "disconnect",
  "connect",
  "lost",
  "reject",
  "queue",
  "finish queue",
  "web merge",
  "web close",
  "merge",
  "hold",
  "retry",
  "rework",
  "QA",
  "revoke",
  "question",
  "answer",
  "restart",
  "minute",
] as const;
it.effect("checks 2000 seeded eight-step merge histories on two PRs", () =>
  Effect.gen(function* () {
    const f = yield* twoPrs;
    const seed = yield* f.store.get("a");
    const original = f.ports.inspect;
    const initial = [yield* original(ref), yield* original(f.other), yield* original(ref)];
    let rng = 420101;
    const random = (n: number) => {
      rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
      return Math.floor((rng / 4294967296) * n);
    };
    const failures = new Map<string, string>();
    const coverage = new Set<string>();
    for (let trial = 0; trial < 2000; trial++) {
      const events: string[] = [];
      const fail = (why: string) => {
        if (!failures.has(why)) failures.set(why, trial + " " + events.join(" "));
      };
      const host = initial.map((p) => ({ ...p }));
      let online = true,
        outcome = "merge",
        question: string | undefined;
      const approved = new Set<number>();
      const granted = new Map<number, { head: string; plan: number }>();
      const grant = (c: Model.State, n: number) => {
        approved.add(n);
        granted.set(n, { head: host[n]!.headSha!, plan: c.planVersion });
      };
      const request = (n: number) => ({
        ...f.request,
        number: n,
        expectedHeadSha: host[n]!.headSha!,
      });
      const answer = (id: string, optionId: string, requestId: string) =>
        f.tools.ops.card({
          kind: "answer",
          cardId: "a",
          requestId,
          input: { askId: id, optionId },
        });
      const step = (n: number, action: (typeof walks)[number], key: string) =>
        Effect.gen(function* () {
          const c = yield* f.store.get("a");
          const p = host[n]!;
          events.push(action + "#" + n);
          switch (action) {
            case "green":
            case "red":
              p.checks = p.checks.map((x) => ({
                ...x,
                status: action === "green" ? "success" : "failure",
              }));
              break;
            case "push":
              p.headSha = key;
              break;
            case "disconnect":
              online = false;
              return;
            case "connect":
              online = true;
              return;
            case "lost":
            case "reject":
            case "queue":
              outcome = action;
              return;
            case "finish queue":
              if (!p.autoMergeEnabled) return false;
              p.autoMergeEnabled = false;
              p.state = "merged";
              break;
            case "web merge":
              p.state = "merged";
              break;
            case "web close":
              p.state = "closed";
              break;
            case "merge":
              if (c.ask && c.ask.gate !== "merge") return false;
              if (c.ask && !requests(c).some((q) => q.number === n && q.state === "asking"))
                return false;
              if (!online || p.autoMergeEnabled || p.state !== "open") return false;
              grant(c, n);
              return yield* f.api.pr(c, {
                kind: "pullRequest",
                cardId: "a",
                by: "user",
                requestId: key,
                input: { pullRequest: request(n), expectedHeadSha: p.headSha, action: "merge" },
              });
            case "hold":
              return yield* f.api.pr(c, {
                kind: "pullRequest",
                cardId: "a",
                by: "user",
                requestId: key,
                input: { action: "hold", pullRequest: request(n) },
              });
            case "retry":
              if (c.ask?.cause?.kind !== "mergeFailed") return false;
              grant(c, requests(c).find((q) => q.state === "failed")?.number ?? n);
              return yield* answer(c.ask.id, "retry", key);
            case "rework":
              yield* f.api.cancelMerge(c);
              approved.clear();
              return yield* f.store.change({ kind: "rework", input: { id: "a" } }, (s, at) =>
                Model.rework(s, at, true),
              );
            case "QA":
              return yield* f.tools.update(lead, {
                qa: {
                  planVersion: c.planVersion,
                  verdict: "passed",
                  commits: host.slice(1).map((pr) => pr.headSha!),
                },
              });
            case "revoke":
              yield* f.api.cancelMerge(c);
              approved.clear();
              return yield* f.store.change({ kind: "revoke", input: { id: "a" } }, (s, at) =>
                Model.setAsk(s, { gate: "merge" }, true, at, true),
              );
            case "question":
              if (c.ask || c.stage !== "active") return false;
              yield* f.tools.update(lead, { ask: { question: "哪个？" }, clientRequestId: key });
              question = (yield* f.store.get("a")).ask?.id;
              return;
            case "answer":
              if (!question) return false;
              question = undefined;
              return yield* f.tools.ops.card({
                kind: "answer",
                cardId: "a",
                requestId: key,
                input: { askId: c.ask?.id, text: "第一个" },
              });
            case "restart":
              return yield* f.tools.ops.recover(yield* f.store.recover());
            case "minute":
              return yield* sweep(f);
          }
          yield* f.api.sync(threadId, { ...ref, number: n });
        });
      f.ports.inspect = (r) =>
        online ? Effect.succeed({ ...host[r.number]! }) : error("unreachable", "offline");
      f.ports.run = (i) =>
        Effect.gen(function* () {
          const p = host[i.number]!;
          if (i.action === "disable-auto-merge") {
            p.autoMergeEnabled = false;
            return;
          }
          const c = yield* f.store.get("a");
          const assigned = granted.get(i.number);
          if (p.state !== "open" || p.autoMergeEnabled || !approved.delete(i.number))
            fail("duplicate or unapproved send");
          if (
            !assigned ||
            assigned.plan !== c.planVersion ||
            c.qa?.planVersion !== c.planVersion ||
            c.qa.verdict !== "passed" ||
            assigned.head !== i.expectedHeadSha ||
            p.headSha !== i.expectedHeadSha ||
            !c.qa.commits.includes(p.headSha!)
          )
            fail("wrong version or QA");
          const result = outcome;
          outcome = "merge";
          if (result === "reject") return yield* error("failed", "rejected");
          if (result === "queue") {
            p.autoMergeEnabled = true;
            return;
          }
          p.state = "merged";
          if (result === "lost") {
            online = false;
            return yield* error("unreachable", "lost");
          }
          return {
            state: "merged",
          } as import("@t3tools/contracts/pullRequest").PullRequestSummary;
        });
      const verify = Effect.gen(function* () {
        const c = yield* f.store.get("a");
        const list = requests(c);
        if (
          list.filter((q) => q.state === "sent").length > 1 ||
          new Set(list.map((q) => q.number)).size !== list.length
        )
          fail("overlapping requests");
        if (question && c.ask?.id !== question) fail("lost question");
        if (!c.grants.some((g) => g.gate === "ship")) fail("lost ship grant");
        return c;
      });
      yield* f.store.change({ kind: "seed", input: { id: "a" } }, () => seed);
      const n = random(2) + 1;
      const start = trial % 5;
      if (start === 0 || start === 1)
        host[n]!.checks = host[n]!.checks.map((x) => ({ ...x, status: "pending" }));
      if (start === 2) outcome = "lost";
      if (start === 3) outcome = "reject";
      if (start === 4) outcome = "queue";
      grant(seed, n);
      yield* Effect.result(f.api.before(threadId, request(n)));
      for (let j = 0; j < 8; j++) {
        const key = "walk-" + trial + "-" + j;
        const action = walks[random(walks.length)]!;
        const ran = yield* Effect.result(step(random(2) + 1, action, key));
        if (ran._tag === "Success" && ran.success !== false) coverage.add(action);
        yield* verify;
      }
      online = true;
      outcome = "merge";
      for (const p of host) p.checks = p.checks.map((x) => ({ ...x, status: "success" }));
      yield* sweep(f);
      const c = yield* verify;
      const list = requests(c);
      if (list.some((q) => q.state === "sent" && !host[q.number]?.autoMergeEnabled))
        fail("orphaned sent");
      if (
        !c.ask &&
        c.stage === "active" &&
        !list.some((q) => q.state === "sent") &&
        list.some((q) => q.state === "waiting")
      )
        fail("orphaned waiting");
      if (
        c.pullRequests.some(
          (p) =>
            p.state === "merging" &&
            !host[p.number]?.autoMergeEnabled &&
            !list.some((q) => q.number === p.number),
        )
      )
        fail("orphaned merging");
    }
    expect(walks.filter((action) => !coverage.has(action))).toEqual([]);
    expect(Object.fromEntries(failures)).toEqual({});
  }).pipe(Effect.provide(db)),
);

it.effect.each([
  "lost-open",
  "lost-merged",
  "pending-offline",
  "other-question",
  "other-merged",
  "stack-open",
])("receipt recovery without a PR event: %s", (scenario) =>
  Effect.gen(function* () {
    const f = yield* twoPrs;
    const stack = scenario === "stack-open";
    f.change({ pending: true });
    yield* f.api.before(
      threadId,
      stack ? { ...f.request, numbers: [1, 2], stackNumber: 4 } : f.request,
    );
    const inspect = f.ports.inspect;
    const run = f.ports.run;
    let offline = scenario === "pending-offline";
    f.ports.inspect = (r) => (offline ? error("unreachable", "offline") : inspect(r));
    f.ports.run = (i) =>
      Effect.gen(function* () {
        yield* run(i);
        if (scenario === "pending-offline")
          return { state: "merged" } as import("@t3tools/contracts/pullRequest").PullRequestSummary;
        offline = true;
        return yield* error("unreachable", "timeout");
      });
    f.change({});
    yield* Effect.result(f.api.sync(threadId, ref));
    if (scenario.startsWith("other-"))
      yield* f.tools.update(lead, { ask: { question: "选哪种颜色？" } });
    expect(f.actions).toHaveLength(scenario === "pending-offline" ? 0 : 1);
    offline = false;
    const merged = scenario.endsWith("merged");
    if (merged) f.change({ state: "merged" });
    yield* sweep(f);
    const c = yield* f.store.get("a");
    expect(requests(c)).toHaveLength(0);
    expect(Model.toCard(c).pullRequests.some((p) => p.state === "merging")).toBe(false);
    if (merged || scenario === "pending-offline")
      expect(c.pullRequests.find((p) => p.number === 2)?.state).toBe("merged");
    else expect(c.reason).toContain("合并请求没有送到");
    if (scenario.startsWith("other-")) expect(c.ask?.question).toBe("选哪种颜色？");
    expect(c.grants.map((g) => g.gate)).toContain("ship");
    yield* f.tools.ops.recover(yield* f.store.recover());
    expect(f.actions.map((i) => i.number)).toEqual([2]);
  }).pipe(Effect.provide(db)),
);
it.effect("multi: a second PR cannot overwrite an outstanding submission", () =>
  Effect.gen(function* () {
    const f = yield* twoPrs;
    f.change({ pending: true });
    yield* f.api.before(threadId, f.request);
    yield* f.api.before(threadId, { ...f.request, number: 1, expectedHeadSha: "b" });
    const inspect = f.ports.inspect;
    const run = f.ports.run;
    f.ports.run = (i) =>
      Effect.gen(function* () {
        yield* run(i);
        if (i.number === 1)
          return { state: "merged" } as import("@t3tools/contracts/pullRequest").PullRequestSummary;
        f.ports.inspect = () => error("unreachable", "offline");
        return yield* error("unreachable", "timeout");
      });
    f.change({});
    yield* f.api.sync(threadId, ref);
    f.ports.inspect = (r) =>
      inspect(r).pipe(Effect.map((p) => ({ ...p, autoMergeEnabled: r.number === 2 })));
    yield* f.api.sync(threadId, f.other);
    yield* sweep(f);
    expect(f.actions.map((a) => a.number)).toEqual([2]);
    expect(
      requests(yield* f.store.get("a"))
        .map((q) => q.state)
        .sort(),
    ).toEqual(["sent", "waiting"]);
    f.ports.inspect = (r) =>
      inspect(r).pipe(Effect.map((p) => (r.number === 2 ? { ...p, state: "merged" as const } : p)));
    yield* sweep(f);
    yield* sweep(f);
    expect(f.actions.map((a) => a.number)).toEqual([2, 1]);
    const c = yield* f.store.get("a");
    expect(c.pullRequests.map((p) => p.state)).toEqual(["merged", "merged"]);
    expect(requests(c)).toHaveLength(0);
  }).pipe(Effect.provide(db)),
);
it.effect.each([
  "merged",
  "closed",
  "unrelated-open",
  "same-merged",
  "retry",
  "push",
  "qa",
  "reject",
  "stop",
])("questions: bind rejection and user decision to the rejected PR: %s", (scenario) =>
  Effect.gen(function* () {
    const f = yield* twoPrs;
    const run = f.ports.run;
    f.ports.run = (i) => run(i).pipe(Effect.andThen(error("failed", "PR #2 合并被拒")));
    yield* Effect.flip(f.api.before(threadId, f.request));
    const first = (yield* f.store.get("a")).ask!;
    expect(first?.cause?.kind).toBe("mergeFailed");
    if (scenario === "same-merged") yield* f.api.sync(threadId, ref, true);
    else
      yield* f.api.sync(
        threadId,
        f.other,
        scenario === "closed" ? "closed" : scenario === "merged",
      );
    const c = yield* f.store.get("a");
    expect(c.grants.map((g) => g.gate)).toContain("ship");
    if (scenario === "same-merged") {
      expect(c.ask).toBeNull();
      expect(requests(c)).toHaveLength(0);
      return;
    }
    expect(c.ask).toEqual(first);
    if (["merged", "closed", "unrelated-open"].includes(scenario)) return;
    if (scenario === "push") f.change({ sha: "changed" });
    if (scenario === "qa")
      yield* f.store.change({ kind: "qa", input: { id: "a" } }, (s) => ({
        ...s,
        qa: { ...s.qa!, commits: ["b"] },
      }));
    if (scenario !== "reject")
      f.ports.run = (i) =>
        run(i).pipe(
          Effect.as({
            state: "merged",
          } as import("@t3tools/contracts/pullRequest").PullRequestSummary),
        );
    const reply = {
      kind: "answer",
      cardId: "a",
      requestId: "retry-2",
      input: { askId: first.id, optionId: scenario === "stop" ? "stop" : "retry" },
    };
    yield* Effect.result(f.tools.ops.card(reply));
    yield* Effect.result(f.tools.ops.card(reply));
    yield* sweep(f);
    const next = yield* f.store.get("a");
    expect(f.actions.map((a) => a.number)).toEqual(
      ["reject", "retry"].includes(scenario) ? [2, 2] : [2],
    );
    if (scenario === "reject") {
      expect(next.ask?.id).not.toBe(first.id);
      expect(next.ask?.cause?.kind).toBe("mergeFailed");
      expect(next.ask?.options.map((o) => o.id)).toEqual(["retry", "stop"]);
      return;
    }
    expect(next.ask).toBeNull();
    expect(requests(next)).toHaveLength(0);
    if (scenario === "stop") expect(next.waiting?.reason).toBe("paused");
    else if (scenario === "retry")
      expect(next.pullRequests.find((p) => p.number === 2)?.state).toBe("merged");
    else {
      expect(next.reason).toMatch(/验收|QA/);
      const flow = Progress.make(f.store, f.tools.ops, () => Effect.succeed({}));
      yield* flow.check(threadId);
      yield* flow.check(threadId);
      expect(f.messages).toEqual([expect.stringMatching(/验收|QA/)]);
    }
  }).pipe(Effect.provide(db)),
);

it.effect("releases an approved PR with no CI when the preceding PR finishes", () =>
  Effect.gen(function* () {
    const f = yield* twoPrs;
    const inspect = f.ports.inspect;
    f.ports.inspect = (r) => inspect(r).pipe(Effect.map((p) => ({ ...p, checks: [] })));
    yield* f.api.before(threadId, f.request);
    const c = yield* f.store.get("a");
    yield* f.api.pr(c, {
      kind: "pullRequest",
      cardId: "a",
      requestId: "yes-other",
      by: "user",
      input: { action: "merge", pullRequest: f.other, expectedHeadSha: "b" },
    });
    expect(f.actions.map((i) => i.number)).toEqual([2]);
    expect(waiting(yield* f.store.get("a"))[0]).toMatchObject({ number: 1, approved: true });
    yield* f.api.sync(threadId, ref, true);
    expect(f.actions.map((i) => i.number)).toEqual([2, 1]);
  }).pipe(Effect.provide(db)),
);

it.effect("a retry needs repository write access and a quoted decision when relayed", () =>
  Effect.gen(function* () {
    const f = yield* twoPrs;
    f.ports.run = () => error("failed", "rejected");
    yield* Effect.flip(f.api.before(threadId, f.request));
    const c = yield* f.store.get("a");
    const askId = c.ask!.id;
    const rpc = Cards.connection(
      f.store,
      {
        canMerge: false,
        projectTitle: () => Effect.succeed("Test"),
        lead: () => Effect.succeed({ projectId, title: "Lead" }),
      },
      f.tools.ops,
    );
    expect(
      (yield* Effect.flip(
        rpc[M.vibebossTaskCardsAnswer]({
          id: "a",
          clientRequestId: "attempt",
          expectedRevision: c.revision,
          askId,
          optionId: "retry",
        }),
      )).code,
    ).toBe("forbidden");
    const tools = yield* fakeTools(f, () => "不要重试");
    expect(
      (yield* Effect.flip(
        tools.update(inbox, {
          card: 1,
          answer: { askId, text: "重试", option: "retry", quote: "重试" },
        }),
      )).code,
    ).toBe("forbidden");
    expect((yield* f.store.get("a")).ask).toEqual(c.ask);
  }).pipe(Effect.provide(db)),
);

it.effect("stopping after rejection keeps another PR's approval paused until resume", () =>
  Effect.gen(function* () {
    const f = yield* twoPrs;
    f.change({ pending: true });
    yield* f.api.before(threadId, { ...f.request, number: 1, expectedHeadSha: "b" });
    f.change({});
    const run = f.ports.run;
    f.ports.run = (i) => run(i).pipe(Effect.andThen(error("failed", "rejected")));
    yield* Effect.flip(f.api.before(threadId, f.request));
    f.ports.run = run;
    const c = yield* f.store.get("a");
    yield* f.tools.ops.card({
      kind: "answer",
      cardId: "a",
      requestId: "stop-rejected",
      input: { askId: c.ask!.id, optionId: "stop" },
    });
    yield* sweep(f);
    expect(f.actions.map((i) => i.number)).toEqual([2]);
    const stopped = yield* f.store.get("a");
    expect(stopped.waiting?.reason).toBe("paused");
    expect(requests(stopped).map((q) => q.number)).toEqual([1]);
    yield* f.store.change({ kind: "resume", input: { id: "a" } }, (s, at) =>
      Model.move(s, "resume", at),
    );
    yield* sweep(f);
    expect(f.actions.map((i) => i.number)).toEqual([2, 1]);
  }).pipe(Effect.provide(db)),
);
