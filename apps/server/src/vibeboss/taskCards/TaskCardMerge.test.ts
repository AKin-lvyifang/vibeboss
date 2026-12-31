import { it, expect } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { PullRequestActionInput } from "@t3tools/contracts/pullRequest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import { ensureVibeBossSchema } from "../VibeBossSchema.ts";
import * as Store from "./TaskCardStore.ts";
import * as Model from "./TaskCardModel.ts";
import * as Merge from "./TaskCardMerge.ts";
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
  const api = Merge.make(store, {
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
    notify: () => Effect.void,
  });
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
    init,
    request,
    confirm,
    actions,
    messages,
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
      expect(Model.toCard(yield* f.store.get("a")).stepsDone).toBe(1);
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
