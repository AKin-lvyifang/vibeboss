import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  RUN_STOPPED_BY_USER_REASON,
  type OrchestrationV2DomainEvent,
} from "@t3tools/contracts/orchestrationV2";
import { commandIndicatesFailure } from "@t3tools/shared/toolOutput";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Effect from "effect/Effect";
import * as Struct from "effect/Struct";
import type { Actions, Result } from "./TaskCardActions.ts";
import * as Model from "./TaskCardModel.ts";
import type { Store } from "./TaskCardStore.ts";

export type Activity = {
  active?: boolean;
  queued?: boolean;
  question?: boolean;
  stopped?: boolean;
  probing?: boolean;
  quota?: boolean;
  error?: string | undefined;
};

export function workerState(status: string): Model.State["roles"][number]["state"] {
  return status === "completed"
    ? "done"
    : status === "failed"
      ? "failed"
      : status === "cancelled" || status === "interrupted"
        ? "stopped"
        : "running";
}
function canWake(activity: Activity, cards: readonly Model.State[]) {
  return (
    !activity.active &&
    !activity.queued &&
    !activity.question &&
    !activity.stopped &&
    !activity.probing &&
    !activity.quota &&
    !cards.some(
      (c) => c.stage === "active" && (c.ask || c.roles.some((r) => r.state === "running")),
    )
  );
}

function stepLabel(c: Model.State, id = Model.currentStep(c.steps)?.id) {
  let i = 0;
  for (const phase of c.steps) {
    if (phase.state === "cut") continue;
    i++;
    if (phase.id === id) return "第" + i + "步「" + phase.title + "」";
    const children = phase.children?.filter((s) => s.state !== "cut") ?? [];
    const j = children.findIndex((s) => s.id === id);
    if (j >= 0) return "第" + i + "." + (j + 1) + "步「" + children[j]!.title + "」";
  }
  return "尚无待办步骤";
}

export const reminder = (c: Model.State, step?: string, done = false) =>
  "#" +
  c.number +
  " " +
  stepLabel(c, step) +
  "，" +
  (done ? "分工已经做完，先看结果，旧 PR 接着用还是关掉，再改卡。" : "请按最新安排改卡。");

function prompt(c: Model.State) {
  return (
    "#" +
    c.number +
    " " +
    stepLabel(c) +
    "，看到" +
    c.unrecorded +
    "。请用 task_card_update 更新：做完就填 finish，没做完用 progress 写做到哪、在等什么，不是这件事就填 progress.state=notThisCard。"
  );
}

function commitTitle(input: unknown, output?: string) {
  const cmd =
    typeof input === "string"
      ? input
      : input && typeof input === "object" && "command" in input
        ? input.command
        : undefined;
  if (
    typeof cmd !== "string" ||
    !/(?:^|&&|;|\n)\s*git\s+(?:(?:-C|-c)\s+\S+\s+)*commit(?:\s|$)/u.test(cmd) ||
    cmd.includes("--dry-run")
  )
    return;
  const title =
    output?.match(/^\[[^\]\n]+\s[\da-f]+\]\s+(.+)$/imu)?.[1] ??
    cmd.match(/(?:-m\s*|--message[= ])["']?([^"'\n]+)/u)?.[1];
  return title ? "提交「" + title.trim().slice(0, 200) + "」" : "新的 Git 提交";
}

function owner(cards: readonly Model.State[], run?: RunId) {
  const active = cards.filter((c) => c.stage === "active");
  if (active.length === 1) return active[0];
  const matching = run ? active.filter((c) => c.meta?.lastRun === run) : [];
  return matching.length === 1 ? matching[0] : undefined;
}

export function make(
  store: Store,
  actions: Actions,
  read: (threadId: ThreadId) => Result<Activity>,
  automatic?: (id: ThreadId) => Result<unknown>,
) {
  const lock = KeyedLock.makeUnsafe<ThreadId>();
  const leads = (id: ThreadId) =>
    store.list(id).pipe(Effect.map((cs) => cs.filter((c) => c.leadThreadId === id)));
  const work = Effect.fn("TaskCardProgress.work")(function* (
    threadId: ThreadId,
    id: string,
    text: string,
    run?: RunId,
    commit = false,
  ) {
    const c = owner(yield* leads(threadId), run);
    if (!c || c.meta?.lastEvent === id || c.meta?.unrecordedEvent) return;
    const recorded = yield* store.change({ kind: "work", input: { id: c.id } }, (s, at) => {
      const left = s.steps
        .flatMap((step) =>
          step.state === "cut" || step.state === "done"
            ? []
            : step.children?.length
              ? step.children
              : [step],
        )
        .filter((step) => step.state !== "done" && step.state !== "cut");
      const only = left[0];
      if (
        commit &&
        !s.provisional &&
        !s.ask &&
        left.length === 1 &&
        only &&
        !only.gate &&
        !only.ask
      ) {
        const tick = (step: typeof only) =>
          step.id === only.id ? { ...step, state: "done" as const, doneAt: at } : step;
        return Model.completeIfReady(
          {
            ...Struct.omit(s, ["reason"]),
            steps: s.steps.map((step) =>
              step.children ? { ...step, children: step.children.map(tick) } : tick(step),
            ),
            meta: {
              ...Struct.omit(s.meta ?? {}, ["retry", "turns", "cancelledStep"]),
              lastEvent: id,
            },
          },
          at,
        );
      }
      return {
        ...s,
        unrecorded: text,
        meta: { ...s.meta, lastEvent: id, unrecordedEvent: { id } },
      };
    });
    if (recorded.stage === "done") yield* actions.notify(recorded);
  });
  const missingReport = (c: Model.State) =>
    !c.report && !c.meta?.reportAsked && Model.readyToFinish(c);
  const check = (threadId: ThreadId) =>
    lock.withLock(
      threadId,
      Effect.gen(function* () {
        const cards = yield* leads(threadId);
        const c = cards.find(
          (s) =>
            s.stage === "active" &&
            (s.meta?.wake ||
              missingReport(s) ||
              (s.unrecorded && s.meta?.unrecordedEvent && !s.meta.unrecordedEvent.asked)),
        );
        if (!c || !canWake(yield* read(threadId), cards)) return;
        const pending = c.meta?.wake;
        const report = !pending && missingReport(c);
        const event = c.meta?.unrecordedEvent;
        const id =
          "card-" +
          (pending?.kind ?? "probe") +
          ":" +
          c.id +
          ":" +
          (pending?.eventId ?? event?.id ?? "report:" + c.planVersion + ":" + c.reworkCount);
        yield* store.change(
          {
            kind: "wake",
            input: { id: c.id, expectedRevision: c.revision },
            delivery: {
              id,
              target: "message",
              body: {
                id,
                threadId,
                text:
                  pending?.text ??
                  (report
                    ? "#" + c.number + " 步骤都做完了，确实做完就填 report，还要用户决定就用 ask。"
                    : prompt(c)),
              },
            },
          },
          (s) => ({
            ...s,
            meta: {
              ...Struct.omit(s.meta ?? {}, ["wake"]),
              ...(report ? { reportAsked: true } : {}),
              ...(!pending && event ? { unrecordedEvent: { ...event, asked: true } } : {}),
            },
          }),
        );
        yield* actions.delivery(id);
      }),
    );
  const failure = Effect.fn("TaskCardProgress.failure")(function* (
    c: Model.State,
    id: string,
    reason: string | undefined,
    task?: string,
    stepId?: string,
  ) {
    if (c.stage !== "active" || c.ask || c.meta?.retry?.some((r) => r.eventId === id)) return;
    const retries = (yield* store.settings).retries;
    const member = task ? c.roles.find((r) => r.taskId === task) : undefined;
    const who = member?.name.trim().slice(0, 300).trimEnd();
    const detail = reason?.trim().slice(0, 6000).trimEnd();
    const step = stepId ?? Model.currentStep(c.steps)?.id ?? "";
    const attempts = (s: Model.State) => s.meta?.retry?.find((r) => r.step === step)?.count ?? 0;
    const versions =
      member?.designRun !== undefined &&
      attempts(c) >= retries &&
      c.leadThreadId &&
      actions.versions
        ? yield* actions
            .versions(c.leadThreadId, c.id, member.threadId)
            .pipe(Effect.orElseSucceed(() => []))
        : [];
    const authors = new Set(
      versions.length && member?.designRun
        ? c.roles
            .filter((r) => r.designRun === member.designRun && r.stepId === member.stepId)
            .map((r) => r.threadId ?? r.taskId)
        : [],
    );
    const draft = [...authors].indexOf(member?.threadId ?? task) + 1;
    const updated = yield* store.change({ kind: "stepFailure", input: { id: c.id } }, (s, at) => {
      if (s.stage !== "active" || s.ask) return s;
      const count = attempts(s) + 1;
      const hint =
        task && count <= retries
          ? "#" +
            s.number +
            " " +
            stepLabel(s, step) +
            "，可以再派一次，还剩 " +
            (retries - count + 1) +
            " 次。"
          : undefined;
      const retry = [
        ...(s.meta?.retry ?? []).filter((r) => r.step !== step),
        { step, count, eventId: id, ...(hint ? { hint } : {}) },
      ];
      const meta = { ...Struct.omit(s.meta ?? {}, ["wake"]), retry };
      if (count > retries)
        return {
          ...s,
          unread: true,
          meta,
          ask: {
            id: "failure:" + id,
            gate: "error",
            question: null,
            ...(detail ? { detail } : {}),
            ...(versions.length
              ? {
                  cause: { kind: "draftMissing" as const, ...(draft ? { draft } : {}) },
                  demoVersions: versions,
                }
              : { cause: { kind: "noResult" as const, ...(who ? { who } : {}) } }),
            askedAt: at,
            options: [
              { id: "retry", role: "primary" },
              { id: versions.length ? "useReturned" : "stop", role: "secondary" },
            ],
          },
        };
      if (task) return { ...s, meta };
      return {
        ...s,
        meta: {
          ...meta,
          wake: { kind: "retry", text: "#" + s.number + " 上一轮中断了，接着做。", eventId: id },
        },
      };
    });
    if (updated.ask) yield* actions.notify(updated);
  });

  const observe = Effect.fn("TaskCardProgress.observe")(function* (e: OrchestrationV2DomainEvent) {
    const thread = e.threadId;
    if (e.type === "plan.updated") {
      const plan = e.payload;
      if (plan.kind !== "todo_list" || plan.status === "superseded" || !plan.steps.length) return;
      const planTotal = plan.steps.length;
      const planDone = plan.steps.filter((step) => step.status === "completed").length;
      for (const card of yield* store.list(thread)) {
        const role = card.roles.findLast((r) => r.threadId === thread);
        if (
          !role?.taskId ||
          role.state !== "running" ||
          card.meta?.remote?.[role.taskId] ||
          (role.planDone === planDone && role.planTotal === planTotal)
        )
          continue;
        yield* store.change({ kind: "role", input: { id: card.id } }, (s) => ({
          ...s,
          roles: s.roles.map((r) => (r.taskId === role.taskId ? { ...r, planDone, planTotal } : r)),
        }));
      }
      return;
    }
    if (e.type === "turn-item.updated") {
      const item = e.payload;
      if (
        item.type === "command_execution" &&
        item.status === "completed" &&
        !commandIndicatesFailure(item)
      ) {
        const title = commitTitle(item.input, item.output);
        if (title) {
          if (automatic) yield* automatic(thread);
          yield* work(thread, item.id, title, item.runId ?? undefined, true);
        }
      }
      if (
        item.type === "run_interrupt_request" &&
        (item.message === RUN_STOPPED_BY_USER_REASON || item.message === "Force stopped by user")
      ) {
        for (const c of yield* leads(thread)) {
          if (c.stage === "active" && !c.ask && Model.toCard(c).status === "running")
            yield* store.change({ kind: "userStop", by: "user", input: { id: c.id } }, (s) =>
              s.ask || s.stage !== "active"
                ? s
                : {
                    ...s,
                    stage: "waiting",
                    waiting: {
                      reason: "paused",
                      autoStart: false,
                      ...(s.reason ? { note: s.reason } : {}),
                    },
                    lead: { ...s.lead, running: false },
                    meta: Struct.omit(s.meta ?? {}, ["wake"]),
                  },
            );
        }
      }
      return;
    }
    if (e.type === "run.updated") {
      const run = e.payload;
      if (!["completed", "failed", "interrupted", "cancelled", "waiting"].includes(run.status))
        return;
      const cards = yield* leads(thread);
      if (!cards.length) return;
      for (const c of cards) {
        if (c.lead?.running && (!c.meta?.lastRun || c.meta.lastRun === run.id))
          yield* store.change({ kind: "role", input: { id: c.id } }, (s) => ({
            ...s,
            lead: { ...s.lead, running: false },
          }));
      }
      const c = owner(cards, run.id);
      if (
        run.status === "failed" &&
        c &&
        !run.restartContinuationOfRunId &&
        !run.usageLimitContinuationOfRunId &&
        !run.userMessageId.startsWith("card-probe:")
      ) {
        const live = yield* read(thread);
        if (!live.quota && !live.stopped) yield* failure(c, run.id, live.error);
      }
      if (!run.userMessageId.startsWith("card-probe:")) yield* check(thread);
    }
    if (e.type === "subagent.updated") {
      const task = e.payload;
      if (task.origin !== "app_owned") return;
      const binding = yield* store.owner(task.id);
      const state = workerState(task.status);
      const patch = { state, ...Model.agentFields(task) };
      if (!binding) return yield* store.updateDeferred(thread, task.id, patch);
      const card = yield* store.get(binding.id);
      const member = card.roles.find((r) => r.taskId === task.id);
      if (
        !member ||
        Object.entries(patch).every(([key, v]) => member[key as keyof typeof patch] === v)
      )
        return;
      const transitioned = member.state !== state;
      const c = yield* store.change({ kind: "role", input: { id: card.id } }, (s, at) => {
        const ended: Model.State = {
          ...s,
          roles: s.roles.map((r) => (r.taskId === task.id ? { ...r, ...patch } : r)),
          ...(transitioned &&
          state === "stopped" &&
          (s.stage === "active" || s.waiting?.reason === "paused")
            ? { meta: { ...s.meta, cancelledStep: binding.step ?? "" } }
            : {}),
        };
        return transitioned && state === "done" ? Model.completeIfReady(ended, at) : ended;
      });
      if (!transitioned) return;
      if (c.stage === "done" && card.stage !== "done") yield* actions.notify(c);
      if (state === "failed") {
        const live = yield* read(
          task.childThreadId && !task.remoteChild ? task.childThreadId : thread,
        );
        if (!live.quota && !live.stopped)
          yield* failure(c, task.id, task.result ?? live.error, task.id, binding.step ?? undefined);
      }
      if (state !== "running") yield* check(thread);
    }
    if (e.type === "runtime-request.updated" && e.payload.status !== "pending")
      yield* check(thread);
  });
  const note = Effect.fn("TaskCardProgress.note")(function* (
    thread: ThreadId,
    run: string,
    user: boolean,
    tasks: readonly string[],
  ) {
    const notes: string[] = [];
    for (const c of yield* leads(thread)) {
      if (c.stage !== "active" && c.waiting?.reason !== "paused") continue;
      const meta = c.meta ?? {};
      if (meta.turns?.last === run) {
        if (meta.turns.note) notes.push(meta.turns.note);
        continue;
      }
      const hints =
        meta.retry?.flatMap((r) => (r.hint && tasks.includes(r.eventId) ? [r.hint] : [])) ?? [];
      const count = Math.min(3, (meta.turns?.count ?? 0) + (user && c.stage === "active" ? 1 : 0));
      const third = count === 3 && meta.turns?.count !== 3;
      const pending = meta.unrecordedEvent;
      const mention = user && c.unrecorded && pending?.asked && !pending.reminded;
      const steps = meta.wake?.kind === "steps" ? meta.wake : undefined;
      const lines = [
        ...hints,
        steps?.text ?? "",
        meta.cancelledStep !== undefined
          ? "分工已停止，" + reminder(c, meta.cancelledStep || undefined)
          : "",
        mention ? prompt(c) : third ? "连续三轮没有更新，" + reminder(c) : "",
      ].filter(Boolean);
      if (!lines.length && count === (meta.turns?.count ?? 0)) continue;
      const text = lines.join("\n");
      yield* store.change(
        { kind: "turnNote", input: { id: c.id, expectedRevision: c.revision } },
        (s) => ({
          ...s,
          meta: {
            ...Struct.omit(meta, ["cancelledStep", ...(steps ? ["wake" as const] : [])]),
            turns: { last: run, count, note: text },
            ...(mention ? { unrecordedEvent: { ...pending, reminded: true } } : {}),
          },
        }),
      );
      if (text) notes.push(text);
    }
    return notes.join("\n");
  });
  return { work, check, observe, note };
}
