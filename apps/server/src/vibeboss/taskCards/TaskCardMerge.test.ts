import { it, expect } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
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
    checks: [{ name: "ci", status: failure ? "failure" : "success", description: null, url: null }],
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
      failure?: boolean;
      queued?: boolean;
      timeout?: boolean;
    }) => {
      sha = input.sha ?? sha;
      base = input.base ?? base;
      state = input.state ?? state;
      conflict = input.conflict ?? false;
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
      steps: [...s.steps, { id: "s2", title: "部署", state: "todo", ask: false }],
    }));
    yield* f.api.sync(threadId, ref, true);
    yield* f.api.sync(threadId, ref, true);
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
      expect(sent.filter((m) => m.threadId === host && m.text.includes("done"))).toHaveLength(1);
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
