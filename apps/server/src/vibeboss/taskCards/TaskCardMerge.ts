import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  ThreadPullRequestKey,
  ThreadPullRequestLinkSource,
} from "@t3tools/contracts/threadPullRequest";
import type {
  PullRequestActionInput,
  PullRequestDetail,
  PullRequestMergeMethod,
  PullRequestSummary,
} from "@t3tools/contracts/pullRequest";
import type {
  TaskCardPrAction,
  TaskCardPullRequest,
  TaskCardStep,
} from "@t3tools/contracts/vibebossTaskCards";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Struct from "effect/Struct";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { threadPullRequestKeysEqual as same } from "../../sourceControl/threadPullRequests.ts";
import { error, type Message, type Result } from "./TaskCardActions.ts";
import type { Store, Operation } from "./TaskCardStore.ts";
import * as Model from "./TaskCardModel.ts";

// Leave disabled through acceptance, including when a card has standing approval.
export const AUTOMATIC_MERGE = false;
type Ref = ThreadPullRequestKey & { projectId: ProjectId };
export type Inspection = Pick<
  PullRequestDetail,
  | "number"
  | "title"
  | "url"
  | "headBranch"
  | "baseBranch"
  | "headSha"
  | "state"
  | "mergeability"
  | "isDraft"
  | "autoMergeEnabled"
  | "mergeQueue"
  | "checks"
  | "changedFiles"
  | "additions"
  | "deletions"
>;
type Scope = { numbers: readonly number[]; stackNumber?: number };
export type Request = Ref &
  Partial<Scope> & {
    card?: number | string;
    expectedHeadSha: string;
    auto?: boolean;
    mergeMethod?: PullRequestMergeMethod;
    unreadable?: boolean;
    implicit?: boolean;
    settleThread?: boolean;
  };
export type Intent = Request & {
  pins: readonly { number: number; headSha: string; baseBranch: string }[];
  planVersion: number;
  submitted?: string;
};
type Ports = {
  inspect: (r: Ref) => Result<Inspection>;
  implicit?: (r: Ref) => Result<boolean>;
  layers: (r: Ref) => Result<Scope | null>;
  run: (action: PullRequestActionInput) => Result<PullRequestSummary | undefined>;
  send: (m: Message) => Result<void>;
  notify: (s: Model.State) => Result<void>;
  settle: (id: ThreadId, refs: ThreadPullRequestKey[], settle: boolean | null) => Result<void>;
};
type PrInput = {
  optionId?: string;
  action?: TaskCardPrAction;
  pullRequest?: ThreadPullRequestKey;
  expectedHeadSha?: string;
  askId?: string;
};
const open = (p: TaskCardPullRequest) => p.state !== "merged" && p.state !== "closed";
const refOf = (p: ThreadPullRequestKey, projectId: ProjectId): Ref => ({
  host: p.host,
  repository: p.repository,
  number: p.number,
  projectId,
});
function snapshot(ref: Ref, d: Inspection): TaskCardPullRequest {
  const checks = d.checks.filter((c) => !c.placeholder);
  const passed = checks.filter((c) => c.status === "success").length;
  const failed = checks.some((c) => ["failure", "action-required", "cancelled"].includes(c.status));
  const pending = checks.some((c) => c.status === "pending" || c.unreported);
  const state =
    d.state !== "open"
      ? d.state
      : d.mergeability === "conflicting"
        ? "conflict"
        : failed
          ? "checksFailed"
          : d.isDraft
            ? "draft"
            : d.autoMergeEnabled || d.mergeQueue
              ? "merging"
              : "open";
  return {
    host: ref.host,
    repository: ref.repository,
    number: ref.number,
    title: d.title,
    url: d.url,
    baseBranch: d.baseBranch,
    headBranch: d.headBranch,
    state,
    headSha: d.headSha ?? null,
    changedFiles: d.changedFiles ?? null,
    additions: d.additions ?? null,
    deletions: d.deletions ?? null,
    checks: checks.length
      ? { state: failed ? "failed" : pending ? "pending" : "passed", passed, total: checks.length }
      : null,
  };
}
const { includesPr } = Model;
function syncState(c: Model.State, fresh: readonly TaskCardPullRequest[], at: string): Model.State {
  const changes = fresh.map((p) => {
    const old = c.pullRequests.find((o) => same(o, p));
    if (old?.headSha === p.headSha && old?.state === "resolving" && p.state === "conflict")
      return { ...p, state: "resolving" as const };
    return p;
  });
  const pullRequests = [
    ...c.pullRequests.filter((o) => !changes.some((p) => same(o, p))),
    ...changes,
  ];
  const ended = changes.filter(
    (p) => !open(p) && c.pullRequests.some((o) => same(o, p) && open(o)),
  );
  const landed = ended.filter((p) => p.state === "merged");
  const remaining = pullRequests.filter(open);
  const done =
    ended.length > 0 && !remaining.length && pullRequests.some((p) => p.state === "merged");
  let ticked = false;
  const tick = (s: TaskCardStep): TaskCardStep =>
    s.state === "cut" || s.state === "done"
      ? s
      : s.children?.length
        ? { ...s, children: s.children.map(tick) }
        : s.gate === "merge"
          ? complete(s)
          : s;
  function complete(s: TaskCardStep): TaskCardStep {
    ticked = true;
    return { ...s, state: "done", doneAt: at };
  }
  const intent = c.meta?.merge;
  const affects = (p: TaskCardPullRequest) => !intent || includesPr(intent, p);
  const resolved = c.ask?.cause?.kind === "mergeFailed" && ended.some(affects);
  const changed = (p: TaskCardPullRequest) =>
    c.pullRequests.some(
      (o) => same(o, p) && (o.headSha !== p.headSha || o.baseBranch !== p.baseBranch),
    );
  const invalid = changes.filter(
    (p) => changed(p) || p.state === "conflict" || p.state === "checksFailed" || !open(p),
  );
  const stale = invalid.some(affects);
  const meta = stale ? Struct.omit(c.meta ?? {}, ["merge"]) : { ...c.meta };
  if (meta.pendingMerges?.length) {
    const moved = changes.find(
      (p) => open(p) && changed(p) && meta.pendingMerges?.some((q) => includesPr(q, p)),
    );
    meta.pendingMerges = meta.pendingMerges.filter((q) => !invalid.some((p) => includesPr(q, p)));
    if (moved)
      meta.wake = {
        kind: "merge",
        eventId: String(c.revision),
        text: "#" + moved.number + " 有新提交，重新验收后再合。",
      };
  }
  let synced: Model.State = {
    ...(resolved ? Struct.omit(c, ["reason"]) : c),
    pullRequests,
    ...(done ? { steps: c.steps.map(tick) } : {}),
    ...(resolved || (stale && c.ask?.gate === "merge") ? { ask: null } : {}),
    meta,
  };
  if (done) synced = Model.consume(synced, at, ["merge"]);
  const next = Model.currentStep(synced.steps);
  const completed = Model.completeIfReady(
    done && !next && synced.steps.length && synced.stage === "active"
      ? { ...synced, meta: { ...synced.meta, landed: true } }
      : synced,
    at,
  );
  if (!ended.length || completed.stage !== "active" || completed.ask || completed.meta?.landed)
    return completed;
  if (remaining.length && landed.length)
    return {
      ...synced,
      meta: {
        ...meta,
        wake: {
          kind: "merge",
          eventId: String(c.revision),
          text:
            landed.map((p) => "#" + p.number).join("、") +
            " 已合并，还差 " +
            remaining.map((p) => "#" + p.number).join("、"),
        },
      },
    };
  if (!landed.length && !ticked) return completed;
  if (!next || !ticked) {
    if (synced.meta?.unrecordedEvent) return synced;
    const id = "merge:" + landed.map((p) => p.host + "/" + p.repository + "#" + p.number).join(",");
    return {
      ...synced,
      unrecorded:
        "已合并 PR " +
        landed
          .map((p) => "#" + p.number)
          .join("、")
          .slice(0, 240),
      meta: { ...synced.meta, lastEvent: id, unrecordedEvent: { id } },
    };
  }
  const prs = pullRequests.map((p) => "#" + p.number).join("、");
  return {
    ...Struct.omit(synced, ["unrecorded"]),
    meta: {
      ...Struct.omit(synced.meta ?? {}, ["retry", "unrecordedEvent", "cancelledStep", "turns"]),
      wake: {
        kind: "merge",
        eventId: String(c.revision),
        text: "#" + c.number + " 的 PR " + prs + " 已合并，请接着做下一步「" + next.title + "」。",
      },
    },
  };
}
const matches = (actual: string, expected: string) =>
  actual === expected ||
  (/^[a-f0-9]{7,}$/iu.test(expected) && actual.toLowerCase().startsWith(expected.toLowerCase()));
export function make(store: Store, io: Ports) {
  const lock = KeyedLock.makeUnsafe<string>();
  const ownership = Effect.fn("TaskCardMerge.owner")(function* (
    threadId: ThreadId,
    r: ThreadPullRequestKey,
    card?: string | number,
  ) {
    const cards = (yield* store.list(threadId)).filter((c) => c.startedAt);
    const linked = cards.filter((c) => c.pullRequests.some((p) => same(p, r)));
    if (card !== undefined) {
      const selected = cards.find((c) => c.id === card || c.number === card);
      if (!selected || linked.some((c) => c.id !== selected.id))
        return yield* error("needs_answer", "请确认 PR 所属的任务卡。");
      return selected;
    }
    if (linked.length === 1) return linked[0];
    const live = cards.filter((c) => c.stage === "active" || c.stage === "waiting");
    if (!linked.length && live.length === 1) return live[0];
    if (live.length > 1 || linked.length > 1)
      return yield* error("needs_answer", "无法确定 PR 属于哪张任务卡。");
    if (cards.length)
      return yield* error("needs_answer", "先把原卡改回进行中（state: running），或新开一张。");
    if ((yield* store.thread(threadId)).choice === "asking")
      return yield* error("needs_answer", "请先确认是否建卡。");
  });
  const write = Effect.fn("TaskCardMerge.write")(function* (
    c: Model.State,
    prs: readonly TaskCardPullRequest[],
  ) {
    if (prs.every((p) => c.pullRequests.some((old) => Equal.equals(old, p)))) return c;
    const updated = yield* store.change(
      { kind: "prSync", input: { id: c.id, expectedRevision: c.revision } },
      (s, at) => syncState(s, prs, at),
    );
    if (
      (updated.stage === "done" && c.stage !== "done") ||
      updated.ask ||
      prs.some((p) => p.state === "conflict" || p.state === "checksFailed")
    )
      yield* io.notify(updated);
    return updated;
  });
  const inspect = (ref: Ref) => io.inspect(ref).pipe(Effect.map((d) => snapshot(ref, d)));
  const sync = Effect.fn("TaskCardMerge.sync")(function* (
    threadId: ThreadId,
    ref: Ref,
    merged: boolean | "closed" = false,
    card?: number | string,
    source: ThreadPullRequestLinkSource = "created",
  ) {
    const c = yield* ownership(threadId, ref, card).pipe(
      Effect.catchIf(
        (e) => card === undefined && e.code === "needs_answer",
        (e) => Effect.logWarning(e.detail).pipe(Effect.as(undefined)),
      ),
    );
    if (!c) return;
    return yield* lock.withLock(
      c.id,
      Effect.gen(function* () {
        const current = yield* store.get(c.id);
        const old = current.pullRequests.find((p) => same(p, ref));
        if (!old && (merged || (source !== "created" && source !== "stack"))) return;
        if (merged && old)
          return yield* write(current, [
            { ...old, state: merged === "closed" ? "closed" : "merged" },
          ]);
        const fresh = yield* inspect(ref);
        if (!old && !open(fresh)) return;
        const updated = yield* write(current, [fresh]);
        const pending = updated.meta?.pendingMerges?.find((q) => includesPr(q, ref));
        if (!pending || updated.ask || fresh.checks?.state !== "passed") return updated;
        return yield* check(
          updated,
          pending,
          pending.submitted ? { id: pending.submitted, intent: pending } : undefined,
        );
      }),
    );
  });
  const cancelMerge = Effect.fn("TaskCardMerge.cancel")(function* (c: Model.State) {
    if (!c.projectId) return;
    for (const p of c.pullRequests.filter(open)) {
      const ref = refOf(p, c.projectId);
      const latest = yield* Effect.result(io.inspect(ref));
      if (latest._tag === "Failure") {
        if (
          p.state === "merging" ||
          p.state === "checksFailed" ||
          (c.meta?.merge?.submitted && same(p, c.meta.merge))
        )
          return yield* latest.failure;
        continue;
      }
      if (
        latest.success.state === "open" &&
        (latest.success.autoMergeEnabled || latest.success.mergeQueue)
      )
        yield* io.run({ ...ref, action: "disable-auto-merge" });
    }
  });
  const check = Effect.fn("TaskCardMerge.check")(function* (
    initial: Model.State,
    r: Request,
    approval?: { id: string; intent?: Intent; resumed?: boolean },
  ) {
    if (
      initial.ask &&
      !(initial.ask.gate === "merge" && approval?.intent && same(approval.intent, r))
    )
      return yield* error("needs_answer", "请先回答任务卡上的问题。");
    if (r.unreadable) return yield* error("unavailable", "暂时无法核对整叠 PR，请稍后重试。");
    const ref = refOf(r, r.projectId);
    let numbers = r.numbers ?? [r.number];
    if (approval && !r.numbers && io.implicit && (yield* io.implicit(ref))) {
      const current = yield* io.layers(ref);
      if (current && current.numbers.length > 1)
        return yield* error("needs_answer", "请由主控通过 pull_request_merge 提交整叠范围后确认。");
    }
    if (approval && (r.numbers || r.implicit)) {
      const scope = yield* io.layers(ref);
      if (
        !scope ||
        (scope.stackNumber !== r.stackNumber && !r.implicit) ||
        !Equal.equals(scope.numbers, numbers)
      )
        return yield* error("conflict", "合并范围已变化，请重新确认。");
      numbers = scope.numbers;
    }
    if (numbers.length > 1 && initial.leadThreadId) {
      for (const number of numbers) {
        const other = yield* ownership(initial.leadThreadId, { ...ref, number }, r.card);
        if (other && other.id !== initial.id)
          return yield* error("needs_answer", "整叠包含其他任务卡的 PR，请分别验收和确认。");
      }
    }
    const views = yield* Effect.forEach(numbers, (n) => inspect({ ...ref, number: n }));
    const top = views.find((v) => v.number === r.number);
    if (!top || !top.headSha) return yield* Model.invalid("无法确认当前提交。");
    const previous = initial.pullRequests.find((p) => same(p, ref));
    const c = yield* write(initial, views);
    if (approval && previous && previous.baseBranch !== top.baseBranch)
      return yield* error("conflict", "目标分支已更新，请重新确认。");
    if (top.state === "merged") return c;
    if (
      views.some(
        (p) =>
          p.state === "conflict" || p.state === "checksFailed" || p.state === "draft" || !open(p),
      )
    )
      return yield* error("needs_answer", "请先处理冲突、检查失败或草稿。");
    const pins = views.map((p) => ({
      number: p.number,
      headSha: p.headSha ?? "",
      baseBranch: p.baseBranch,
    }));
    if (
      !matches(top.headSha, r.expectedHeadSha) ||
      (approval?.intent &&
        (!Equal.equals(approval.intent.pins, pins) ||
          approval.intent.planVersion !== c.planVersion))
    )
      return yield* error("conflict", "提交或目标分支已更新，请重新验收并确认。");
    const heads = views.map((p) => ({
      host: p.host,
      repository: p.repository,
      number: p.number,
      headSha: p.headSha ?? "",
    }));
    const reason = Model.mergeBlock(c, heads);
    if (reason && reason !== "authorization") {
      if (!previous && reason.startsWith("qa"))
        return yield* Model.invalid("PR #" + r.number + " 刚记到卡上，请重填一次 QA 再合。");
      if (approval?.resumed && reason.startsWith("qa") && c.leadThreadId)
        yield* io.send({
          threadId: c.leadThreadId,
          id: "qa:" + approval.id,
          text: "用户要合并 #" + r.number + "，请先补验收再合。",
        });
      return yield* Model.invalid("无法合并，请核对未完成步骤和当前提交的 QA。" + reason);
    }
    const intent: Intent = { ...r, expectedHeadSha: top.headSha, pins, planVersion: c.planVersion };
    if (!approval && (!AUTOMATIC_MERGE || reason === "authorization")) {
      const pending = yield* store.change(
        { kind: "mergeQuestion", input: { id: c.id, expectedRevision: c.revision } },
        (s, at) => ({
          ...s,
          unread: true,
          meta: { ...s.meta, merge: intent },
          ask: {
            gate: "merge",
            id: "merge:" + s.id + ":" + s.revision,
            askedAt: at,
            question: null,
            options: [
              { id: "merge", role: "primary" },
              { id: "hold", role: "secondary" },
            ],
          },
        }),
      );
      yield* io.notify(pending);
      return yield* error("needs_answer", "已停下等用户确认合并。请勿改用命令行。");
    }
    const submission = approval?.id ?? "auto:" + c.id + ":" + c.revision;

    const others = (c.meta?.pendingMerges ?? []).filter((q) => !same(q, ref));
    const wait = r.auto && views.some((p) => p.checks?.state === "pending");
    if (wait && initial.meta?.pendingMerges?.some((q) => q === r)) return c;
    const queued = yield* store.change(
      {
        kind: "merging",
        by: approval ? "user" : "server",
        input: { id: c.id, expectedRevision: c.revision },
      },
      (s) => ({
        ...s,
        ask: null,
        meta: wait
          ? {
              ...Struct.omit(s.meta ?? {}, ["merge"]),
              pendingMerges: [...others, approval ? { ...intent, submitted: approval.id } : intent],
            }
          : { ...s.meta, pendingMerges: others, merge: { ...intent, submitted: submission } },
        pullRequests: wait
          ? s.pullRequests
          : s.pullRequests.map((p) =>
              includesPr(intent, p) ? { ...p, state: "merging" as const } : p,
            ),
      }),
    );
    if (wait) return queued;
    const leaves = c.steps.flatMap((s) => s.children ?? [s]);
    const more =
      c.pullRequests.some((p) => open(p) && !views.some((v) => same(p, v))) ||
      leaves.some((s) => s.state !== "done" && s.state !== "cut" && s.gate !== "merge") ||
      (c.leadThreadId &&
        (yield* store.list(c.leadThreadId)).some((x) => x.id !== c.id && x.stage === "active"));
    if (c.leadThreadId)
      yield* io.settle(c.leadThreadId, heads, more ? false : (r.settleThread ?? null));
    const result = yield* Effect.result(
      io.run({
        ...ref,
        expectedHeadSha: top.headSha,
        action: "merge",
        replyWithSummary: true,
        ...(r.mergeMethod ? { mergeMethod: r.mergeMethod } : {}),
        ...(r.stackNumber
          ? {
              stackNumber: r.stackNumber,
              expectedStackHeads: pins.map(({ number, headSha }) => ({ number, headSha })),
            }
          : {}),
      }),
    );
    if (result._tag === "Success") {
      if (result.success?.state === "merged")
        return yield* write(
          queued,
          views.map((p) => ({ ...p, state: "merged" })),
        );
      return queued;
    }
    const latest = yield* inspect(ref);
    if (latest.state === "merged" || latest.state === "merging")
      return yield* write(queued, [latest]);
    yield* store.change({ kind: "mergeFailed", input: { id: c.id } }, (s, at) => ({
      ...syncState(s, [latest], at),
      ...(result.failure.code !== "unreachable" && s.meta
        ? { meta: Struct.omit(s.meta, ["merge"]) }
        : {}),
      unread: true,
      reason: result.failure.detail.slice(0, 300),
      ask: {
        id: "failure:" + submission.slice(-100),
        gate: "error",
        question: null,
        askedAt: at,
        cause: { kind: "mergeFailed" },
        options: [
          { id: "retry", role: "primary" },
          { id: "stop", role: "secondary" },
        ],
      },
    }));
    return yield* result.failure;
  });
  const before = Effect.fn("TaskCardMerge.before")(function* (threadId: ThreadId, r: Request) {
    const c = yield* ownership(threadId, r, r.card);
    if (!c) return false;
    if (c.stage !== "active")
      return yield* error("needs_answer", "请先用 state: running 打开任务卡。");
    const result = yield* lock.withLock(c.id, check(c, r));
    return result.pullRequests.find((p) => same(p, r))?.state === "merged"
      ? ("merged" as const)
      : ("open" as const);
  });
  const pr = Effect.fn("TaskCardMerge.pr")(function* (c: Model.State, op: Operation) {
    const input = op.input as PrInput;
    const action = input.action ?? input.optionId;
    const intent = c.meta?.merge;
    const key = input.pullRequest ?? intent ?? Model.toCard(c).pullRequest;
    if (!key || !c.projectId || !c.leadThreadId) return yield* Model.invalid("任务卡没有关联 PR。");
    const target = c.pullRequests.find((p) => same(p, key));
    if (!target) return yield* Model.invalid("PR 不属于这张卡。");
    const ref = refOf(key, c.projectId);
    const id = op.requestId;
    if (action === "merge" && intent?.submitted === id) {
      const latest = yield* inspect(ref);
      if (latest.state === "merged" || latest.state === "merging")
        return Model.toCard(yield* write(c, [latest]));
      return yield* error("unreachable", "平台尚未确认，请核对后再合并。");
    }
    if (action === "merge") {
      if (
        op.by === "agent" ||
        (op.kind === "answer" && (!intent || !input.askId || c.ask?.id !== input.askId))
      )
        return yield* error("forbidden", "合并需要本人确认。");
      const expectedHeadSha = input.expectedHeadSha ?? intent?.expectedHeadSha;
      if (!expectedHeadSha) return yield* error("conflict", "请刷新卡片后确认提交。");
      const resumed =
        open(target) &&
        (c.stage === "done" || (c.stage === "waiting" && c.waiting?.reason === "hold"));
      if (resumed) {
        c = yield* store.change(
          { kind: "resume", by: "user", input: { id: c.id, expectedRevision: c.revision } },
          (s) => ({ ...s, stage: "active", finishedAt: null, waiting: null }),
        );
      }
      const use = intent && same(intent, ref) ? intent : undefined;
      const merged = yield* lock.withLock(
        c.id,
        check(
          c,
          { ...use, ...ref, expectedHeadSha },
          { id, resumed, ...(use ? { intent: use } : {}) },
        ),
      );
      return Model.toCard(merged);
    }
    if (action === "hold") {
      yield* cancelMerge(c);
      return Model.toCard(
        yield* store.change(
          {
            kind: "hold",
            by: "user",
            applying: id,
            input: { id: c.id, clientRequestId: "apply:" + id },
          },
          (s, at) =>
            Model.setAsk(
              {
                ...s,
                ask: null,
                stage: "waiting",
                waiting: { reason: "hold", gate: "merge", autoStart: false },
              },
              { gate: "merge" },
              true,
              at,
              true,
            ),
        ),
      );
    }
    if (action === "ready") {
      yield* io.run({ ...ref, action: "ready" });
      return Model.toCard(yield* write(c, [yield* inspect(ref)]));
    }
    if (action !== "resolve" && action !== "fix") return yield* Model.invalid("请选择合并或暂缓。");
    const text =
      "#" +
      c.number +
      " 请" +
      (action === "resolve" ? "解决冲突" : "修复未通过的检查") +
      "，" +
      ref.repository +
      " #" +
      ref.number +
      "。完成后重新验收。";
    yield* io.send({ id: "pr:" + id, threadId: c.leadThreadId, text, user: true });
    return Model.toCard(
      yield* store.change({ kind: action, by: "user", input: { id: c.id } }, (s) => ({
        ...s,
        qa: null,
        ask: null,
        reworking: true,
        pullRequests: s.pullRequests.map((p) =>
          same(p, key)
            ? { ...p, state: action === "resolve" ? ("resolving" as const) : ("open" as const) }
            : p,
        ),
      })),
    );
  });
  return { sync, before, pr, cancelMerge };
}
