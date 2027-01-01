import * as Progress from "./TaskCardProgress.ts";
import * as TaskCardTurn from "./TaskCardTurn.ts";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { isSuperAgent } from "@t3tools/contracts/vibebossSuperAgent";
import {
  CommandId,
  MessageId,
  RuntimeRequestId,
  type RunId,
  NodeId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import {
  isDelegatedAppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ConversationMessage,
} from "@t3tools/contracts/orchestrationV2";
import { TaskCardError, type TaskCardRecord } from "@t3tools/contracts/vibebossTaskCards";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { ServerConfig } from "../../config.ts";
import { mergeMarker } from "../AgentCliGuard.ts";
import * as PubSub from "effect/PubSub";
import * as Files from "./TaskCardFiles.ts";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import { OrchestratorV2 } from "../../orchestration-v2/Orchestrator.ts";
import {
  ThreadManagementService,
  latestActiveRun,
} from "../../orchestration-v2/ThreadManagementService.ts";
import { PullRequestService } from "../../pullRequest/PullRequestService.ts";
import { visibleThreadPullRequests } from "../../sourceControl/threadPullRequests.ts";
import * as Merge from "./TaskCardMerge.ts";
import { pending } from "./TaskCardMergeState.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import { RemoteDelegation } from "../../peer/RemoteDelegation.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import * as SuperRuntime from "../superAgent/Runtime.ts";
import { refreshUsageOnce } from "../superAgent/AutoStart.ts";
import * as Demo from "../VibeBossDemoStatus.ts";
import * as Rules from "../VibeBoss.ts";
import * as Tasks from "./TaskCards.ts";
import * as Actions from "./TaskCardActions.ts";
import * as Tools from "./TaskCardTools.ts";
import { Runtime } from "./TaskCardRuntime.ts";
import * as Model from "./TaskCardModel.ts";

const failed = (e: unknown) => (Model.isError(e) ? e : Actions.error("failed", String(e)));
const undelivered = (e: unknown) =>
  Model.isError(e) ? e : Actions.error("undelivered", String(e));
function ownerText(
  m: Pick<
    OrchestrationV2ConversationMessage,
    "role" | "createdBy" | "creationSource" | "id" | "text"
  >,
) {
  if (m.role !== "user" || m.createdBy !== "user" || !["web", "mobile"].includes(m.creationSource))
    return "";
  if (!m.id.startsWith("async-answer:")) return m.text.trim();
  return m.text
    .split("\n\n")
    .flatMap((part) => part.split("\n").slice(1))
    .join("\n")
    .trim();
}
const make = Effect.gen(function* () {
  const config = yield* ServerConfig;
  const { stateDir } = config;
  const tasks = yield* Tasks.make().pipe(Effect.orDie);
  const { store, agent } = tasks;
  const environmentId = yield* (yield* ServerEnvironment).getEnvironmentId;
  const threads = yield* ThreadManagementService;
  const engine = yield* OrchestratorV2;
  const remote = yield* RemoteDelegation;
  const projects = yield* ProjectService;
  const providers = yield* ProviderRegistry;
  const settings = yield* ServerSettingsService;
  const path = yield* Path.Path;
  const rules = Rules.readConfig();
  const resources = yield* Effect.context<Effect.Services<typeof rules>>();
  const host = agent.state.pipe(
    Effect.map((s) => (s.host?.environmentId === environmentId ? s.threadId : null)),
    Effect.mapError(failed),
  );
  const shell = Effect.fn("TaskCardLive.thread")(function* (threadId: ThreadId) {
    const t = yield* threads.getThreadShell(threadId);
    if (!t || t.archivedAt || t.deletedAt)
      return yield* Actions.error("undelivered", "No active conversation for " + threadId);
    return t;
  }, Effect.mapError(failed));
  const caller = Effect.fn("TaskCardLive.caller")(function* (
    threadId: ThreadId,
    member = false,
  ): Effect.fn.Return<Tools.Caller, TaskCardError> {
    const t = yield* shell(threadId);
    const role =
      member || isDelegatedAppThread(t)
        ? "member"
        : isSuperAgent({ threadId, projectId: t.projectId })
          ? "super"
          : "lead";
    return {
      threadId,
      role,
      projectId: t.projectId,
      title: t.title,
      lead: { providerInstanceId: t.providerInstanceId, running: !!t.activeRunId },
      ...(t.activeRunId ? { runId: t.activeRunId } : {}),
    };
  });
  const origin = Effect.fn("TaskCardLive.origin")(function* (
    threadId: ThreadId,
    recent: boolean | readonly MessageId[] = false,
    since?: string,
  ) {
    const t = yield* shell(threadId);
    const runId = t.activeRunId ?? t.latestRunId;
    const records = yield* threads.getThreadRecords(threadId, ["messages"], {
      messageRoles: ["user"],
      ...(typeof recent !== "boolean"
        ? { messageIds: recent }
        : runId && !recent
          ? { messageRunIds: [runId] }
          : { recentMessageLimit: 40 }),
    });
    const messages: Model.Source[] = records.messages.flatMap((m) => {
      if (since && DateTime.toEpochMillis(m.createdAt) <= Date.parse(since)) return [];
      const text = ownerText(m);
      return text ||
        (m.role === "user" &&
          m.createdBy === "user" &&
          ["web", "mobile"].includes(m.creationSource) &&
          m.attachments.length)
        ? [
            {
              environmentId,
              threadId,
              messageId: m.id,
              createdAt: DateTime.formatIso(m.createdAt),
              text,
              attachments: m.attachments,
              ...(m.runId ? { runId: m.runId } : {}),
            },
          ]
        : [];
    });
    return { messages };
  }, Effect.mapError(failed));
  const refreshUsageLimits = refreshUsageOnce((id: ProviderInstanceId) =>
    providers.refreshUsageLimits(id),
  );
  const prepare = Effect.fn("TaskCardLive.prepare")(function* (
    card: Model.State,
    id: string,
    override?: string,
    refreshUsage = false,
  ) {
    const project = card.projectId
      ? Option.getOrUndefined(yield* projects.getById(card.projectId))
      : undefined;
    if (!project || !card.projectId)
      return yield* Actions.error(
        "not_found",
        "Project not found. Use t3_project_create. " +
          (yield* projects.listShells()).map((p) => p.title).join(", "),
      );
    const defaults = resolveProjectSettings(
      yield* settings.getSettings,
      card.projectId,
      project,
    ).settings;
    const configured = (yield* rules.pipe(Effect.provide(resources))).lead.providerInstanceId;
    const fallback = defaults.defaultModelSelection ?? (yield* agent.state).modelSelection;
    const target = override || configured || fallback?.instanceId;
    if (refreshUsage && target) yield* refreshUsageLimits(ProviderInstanceId.make(target));
    const list = (yield* providers.getProviders).filter((p) => p.enabled && p.installed);
    const provider = list.find((p) => p.instanceId === target);
    if (!provider)
      return yield* Actions.error("unavailable", "No configured project lead available.");
    const model =
      fallback?.instanceId === target
        ? fallback?.model
        : (provider.models.find((m) => m.isDefault)?.slug ?? provider.models[0]?.slug);
    if (!model) return yield* Actions.error("unavailable", "Select a model for the project lead.");
    const time = DateTime.toEpochMillis(yield* DateTime.now);
    if (exhaustedUsageWindow(provider, time, model))
      return {
        quota: provider.displayName ?? provider.driver,
        alternatives: list
          .filter((p) => p.instanceId !== target && !exhaustedUsageWindow(p, time))
          .map((p) => ({ id: p.instanceId, label: (p.displayName ?? p.driver).slice(0, 40) })),
      };
    const modelSelection =
      fallback && fallback.instanceId === target
        ? fallback
        : { instanceId: provider.instanceId, model };
    const threadId = ThreadId.make("task-card:" + id);
    const create = threads
      .dispatch({
        type: "thread.create",
        createdBy: "agent",
        creationSource: "server",
        commandId: CommandId.make("create:" + id),
        threadId,
        projectId: card.projectId,
        title: card.title,
        modelSelection,
        runtimeMode: defaults.defaultRuntimeMode,
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      })
      .pipe(Effect.asVoid, Effect.mapError(failed));
    return {
      threadId,
      create,
      usageLimits: provider.usageLimits,
      lead: {
        running: true,
        providerInstanceId: provider.instanceId,
        driver: provider.driver,
        model,
      },
    };
  }, Effect.mapError(failed));
  const send = Effect.fn("TaskCardLive.send")(function* (m: Actions.Message) {
    const thread = yield* shell(m.threadId);
    const commandId = CommandId.make(m.id);
    if (yield* threads.hasReceipt(commandId)) return;
    if (m.runtime?.threadId === m.threadId) {
      const requestId = RuntimeRequestId.make(m.runtime.requestId);
      const requests = yield* threads.getThreadRecords(m.threadId, ["runtimeRequests"], {
        runtimeRequestStatuses: ["pending"],
      });
      if (!requests.runtimeRequests.some((r) => r.id === requestId))
        return yield* Actions.error("conflict", "The native question has expired.");
      yield* engine.dispatch({
        type: "runtime-request.respond",
        threadId: m.threadId,
        commandId,
        requestId,
        createdBy: "user",
        creationSource: "server",
        ...(m.runtime.questionId
          ? { answers: { [m.runtime.questionId]: m.text } }
          : { decision: m.decision === "approve" ? ("accept" as const) : ("decline" as const) }),
      });
      return;
    }
    const superAgent = isSuperAgent({ threadId: m.threadId })
      ? SuperRuntime.get(stateDir)
      : undefined;
    yield* threads.sendToThread({
      projectId: thread.projectId,
      commandId,
      threadId: m.threadId,
      messageId: MessageId.make(m.id),
      // It lands in the turn that answers the user, and the newest words would win over theirs.
      text:
        superAgent && m.system && thread.activeRunId
          ? m.text +
            "\n\n这是系统通知，不是用户的新要求。用户这一轮说的事还没做完的，先全部做完，再顺带说这件。"
          : m.text,
      attachments: m.attachments ?? [],
      ...(superAgent ? { modelSelection: yield* superAgent.selection(undefined) } : {}),
      ...Actions.messageDelivery(m, !!thread.pendingRuntimeRequest),
    });
  }, Effect.mapError(undelivered));
  const item = Effect.fn("TaskCardLive.item")(function* (threadId: ThreadId, id: string) {
    const { turnItems } = yield* threads.getThreadRecords(threadId, ["turnItems"], {
      turnItemId: TurnItemId.make(id),
    });
    const row = turnItems[0];
    return row?.type === "task_card" ? row : undefined;
  }, Effect.mapError(failed));
  const record = Effect.fn("TaskCardLive.record")(function* (record: TaskCardRecord) {
    const { threadId, recordId } = record;
    const old = yield* item(threadId, recordId);
    if (old && old.record.revision >= record.revision) return;
    const t = yield* shell(threadId);
    const runId = old?.runId ?? t.activeRunId ?? t.latestRunId;
    if (!runId) return yield* Actions.error("undelivered", "No turn available for the task card.");
    const run = (yield* threads.getThreadRecords(threadId, ["runs"], { runIds: [runId] })).runs[0];
    const nodeId = old?.nodeId ?? run?.rootNodeId;
    if (!nodeId) return yield* Actions.error("undelivered", "No root for this turn.");
    yield* engine.dispatch({
      type: "task_card.record",
      commandId: CommandId.make("row:" + recordId + ":" + record.revision),
      threadId,
      runId,
      nodeId,
      record,
    });
  }, Effect.mapError(undelivered));
  const stop = Effect.fn("TaskCardLive.stop")(function* (
    c: Model.State,
    ids: readonly string[],
    interrupt: boolean,
    id: string,
    runId?: RunId,
  ) {
    const threadId = c.leadThreadId;
    if (!threadId) return;
    const t = yield* shell(threadId);
    const { subagents, runs } = yield* threads.getThreadRecords(threadId, ["subagents", "runs"], {
      subagentIds: ids.map((x) => NodeId.make(x)),
    });
    const reason = "Stopped for task card #" + c.number;
    for (const task of subagents) {
      if (
        task.origin !== "app_owned" ||
        !ids.includes(task.id) ||
        ["completed", "cancelled", "failed", "interrupted"].includes(task.status)
      )
        continue;
      const child = task.childThreadId;
      const commandId = CommandId.make(id + ":" + task.id);
      if (!child) {
        if (task.remoteChild)
          yield* remote
            .cancel(
              {
                environmentId,
                capabilities: new Set(["orchestration"]),
                issuedAt: 0,
                requestNamespace: id,
                client: undefined,
                thread: {
                  threadId,
                  providerInstanceId: t.providerInstanceId,
                  providerSessionId: id,
                },
              },
              task,
              { reason, clientRequestId: id + ":" + task.id },
            )
            .pipe(Effect.mapError((e) => Actions.error("unreachable", e.message)));
        continue;
      }
      yield* threads.cancelDelegatedTask({
        parentThreadId: threadId,
        taskId: task.id,
        command: {
          type: "thread.stop",
          commandId,
          threadId: child,
          stopDelegatedTasks: false,
          reason,
          stoppedBy: { threadId },
        },
        stopDescendants: (remoteDispatch) =>
          threads.stopDelegatedTasks({
            threadId: child,
            commandId,
            reason,
            stoppedBy: { threadId },
            remoteDispatch,
          }),
      });
    }
    const run = latestActiveRun({ runs });
    if (interrupt && run && (!runId || run.id === runId))
      yield* engine.dispatch({
        type: "run.interrupt",
        threadId,
        runId: run.id,
        reason,
        holdQueue: true,
        commandId: CommandId.make(id + ":stop"),
      });
  }, Effect.mapError(failed));
  const prs = yield* PullRequestService;
  const refresh = Effect.fn("TaskCardLive.prRefresh")(function* (
    threadId: ThreadId,
    settle = true,
  ) {
    const t = yield* shell(threadId);
    for (const link of visibleThreadPullRequests(t.pullRequests ?? [])) {
      yield* merge.sync(
        threadId,
        {
          host: link.host,
          repository: link.repository,
          number: link.number,
          projectId: t.projectId,
        },
        link.snapshot?.state === "closed" ? "closed" : link.snapshot?.state === "merged",
        undefined,
        link.source,
        settle,
      );
    }
  });
  const files = yield* Files.make(store, environmentId);
  const io: Actions.Ports = {
    adopt: (input, context) =>
      demo
        .adopt(input, (data) => executor.adopt({ ...data, ...context }))
        .pipe(Effect.asVoid, Effect.mapError(failed)),
    checkFile: Effect.fn("TaskCardLive.checkFile")(function* (threadId: ThreadId, file: string) {
      const t = yield* shell(threadId);
      const project = yield* projects.getById(t.projectId);
      if (Option.isNone(project)) return yield* Model.invalid("找不到主控项目。");
      const root = yield* fs.realPath(t.worktreePath ?? project.value.workspaceRoot);
      const child = yield* fs.realPath(path.resolve(root, file));
      const rel = path.relative(root, child);
      if (!rel || rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel))
        return yield* Model.invalid("方案文件须在主控工作目录内。");
    }, Effect.mapError(failed)),
    recoverFile: files.deliver,
    pr: (c, op) => merge.pr(c, op),
    cancelMerge: (c) => merge.cancelMerge(c),
    settleThread: Effect.fn("TaskCardLive.settleThread")(function* (
      threadId: ThreadId,
      settled: boolean,
    ) {
      const { settledOverride } = yield* shell(threadId);
      if ((settledOverride === "settled") === settled) return;
      const id = `card-${settled ? "settle" : "unsettle"}:${threadId}:${DateTime.toEpochMillis(yield* DateTime.now)}`;
      const target = { commandId: CommandId.make(id), threadId };
      yield* engine.dispatch(
        settled
          ? { type: "thread.settle", ...target }
          : { type: "thread.unsettle", ...target, reason: "user" },
      );
    }, Effect.mapError(failed)),
    settlePending: (c) => merge.settlePending(c).pipe(Effect.tap(monitor)),
    refresh: (threadId) => refresh(threadId, false),
    environmentId,
    prepare,
    send,
    origin,
    record,
    stop,
    running: (threadId) => shell(threadId).pipe(Effect.map((t) => t.activeRunId ?? null)),
    activity: Effect.fn("TaskCardLive.activity")(function* (
      threadId: ThreadId,
      ids: readonly string[],
    ) {
      const t = yield* threads.getThreadShell(threadId);
      const subagents =
        t && ids.length
          ? (yield* threads.getThreadRecords(threadId, ["subagents"], {
              subagentIds: ids.map((id) => NodeId.make(id)),
            })).subagents
          : [];
      return {
        running: !!t?.activeRunId && !t.archivedAt && !t.deletedAt,
        workers: new Map(
          subagents.map((task) => [task.id, Progress.workerState(task.status)] as const),
        ),
      };
    }, Effect.mapError(failed)),
    superThread: host,
    notifyLinked: Effect.suspend(() => agent.notifyLinked()),
    projects: projects.listShells().pipe(Effect.mapError(failed)),
    versions: (threadId, cardId, excludeAuthor) =>
      demo.versionsForCard(threadId, cardId, excludeAuthor).pipe(Effect.mapError(failed)),
    remoteRecord: (op) =>
      agent.peerTasks()?.record(op) ??
      Effect.fail(Actions.error("unavailable", "Remote card unavailable")),
    readRecord: (threadId, id) =>
      item(threadId, id).pipe(
        Effect.flatMap((row) =>
          row
            ? Effect.succeed(row.record)
            : Effect.fail(Actions.error("not_found", "Record not found.")),
        ),
      ),
  };
  const executor = yield* Actions.make(store, io);
  const demo = yield* Demo.makeWithAdoption(executor.adopt);
  const merge = Merge.make(store, {
    inspect: (ref) =>
      prs
        .invalidate({ reference: ref })
        .pipe(Effect.andThen(prs.detail(ref)), Effect.mapError(failed)),
    implicit: (ref) => prs.mergeLandsStack(ref),
    layers: (ref) =>
      prs.stack(ref, { bypassCache: true, includeDetails: false }).pipe(
        Effect.map((stack) => {
          const end = stack?.layers.findIndex((l) => l.number === ref.number) ?? -1;
          if (!stack || end < 0) return null;
          return {
            stackNumber: stack.number,
            numbers: stack.layers
              .slice(0, end + 1)
              .filter((l) => l.state === "open")
              .map((l) => l.number),
          };
        }),
        Effect.mapError(failed),
      ),
    run: (input) =>
      prs
        .runAction(input)
        .pipe(
          Effect.mapError((e) =>
            Actions.error(
              /timed? ?out|timeout|network|disconnect|socket|超时|断开/iu.test(e.message)
                ? "unreachable"
                : "failed",
              e.message,
            ),
          ),
        ),
    notify: executor.notify,
    send,
    settle: (threadId, pullRequests, settleThread) =>
      engine
        .dispatch({
          type: "thread.pull-request.merge-settlement",
          commandId: CommandId.make(
            "card-settlement:" + threadId + ":" + DateTime.toEpochMillis(DateTime.nowUnsafe()),
          ),
          threadId,
          pullRequests,
          settleThread,
        })
        .pipe(Effect.asVoid, Effect.mapError(failed)),
  });
  const tools = Tools.make(store, executor, io);

  const fs = yield* FileSystem.FileSystem;
  const activity = Effect.fn("TaskCardLive.activity")(function* (id: ThreadId) {
    const t = yield* shell(id);
    const { runs, subagents } = yield* threads.getThreadRecords(id, ["runs", "subagents"], {
      runStatuses: ["queued", "starting", "preparing", "running", "waiting"],
      latestRunLimit: 1,
      subagentStatuses: ["pending", "running", "waiting"],
    });
    const latest = runs.find((r) => r.id === t.latestRunId);
    return {
      active:
        !!t.activeRunId ||
        subagents.length > 0 ||
        runs.some((r) => ["starting", "preparing", "running", "waiting"].includes(r.status)),
      queued: runs.some((r) => r.status === "queued"),
      question: !!t.pendingRuntimeRequest,
      stopped: !!t.latestRunStopRequested,
      probing: latest?.userMessageId.startsWith("card-probe:") ?? false,
      quota: t.lastErrorClass === "usage_limit",
      error: t.lastError ?? undefined,
    };
  }, Effect.mapError(failed));
  const progress = Progress.make(store, executor, activity, (id) =>
    caller(id).pipe(Effect.flatMap((p) => tools.automatic(p))),
  );
  yield* TaskCardTurn.register(config, progress.note);
  const guardDir = stateDir + "/vibeboss/agent-cli-guard/cards";
  const guard = Effect.fn("TaskCardLive.guard")(function* (id: ThreadId, remote = false) {
    const path = mergeMarker(stateDir, id);
    const choice = remote ? "carded" : (yield* store.thread(id)).choice;
    const active = choice === "asking" || choice === "carded";
    if (active && !(yield* fs.exists(path))) {
      yield* fs.makeDirectory(guardDir, { recursive: true });
      yield* fs.writeFileString(path, "");
    } else if (!active) yield* fs.remove(path, { force: true });
  }, Effect.catchCause(Effect.logWarning));
  const observe = Effect.fn("TaskCardLive.observe")(function* (event: OrchestrationV2DomainEvent) {
    if (event.type === "thread.created" && event.payload.delegatedFrom?.taskCard !== undefined)
      yield* guard(event.threadId, true);
    if (
      event.type === "thread.pull-request-link-updated" ||
      event.type === "thread.pull-request-synced"
    ) {
      if (!(yield* store.thread(event.threadId)).cardIds.length) return;
      const t = yield* shell(event.threadId);
      const links =
        event.type === "thread.pull-request-link-updated"
          ? [event.payload]
          : (event.payload.pullRequests ?? []);
      for (const link of visibleThreadPullRequests(links))
        yield* merge.sync(
          event.threadId,
          {
            host: link.host,
            repository: link.repository,
            number: link.number,
            projectId: t.projectId,
          },
          link.snapshot?.state === "closed" ? "closed" : link.snapshot?.state === "merged",
          undefined,
          link.source,
        );
      return;
    }
    if (event.type === "turn-item.updated") {
      const item = event.payload;
      yield* progress.observe(event);
      if (item.type !== "user_input_request" && item.type !== "approval_request") return;
      if (item.status === "completed" || item.status === "failed") return;
      const cards = (yield* store.list(event.threadId)).filter(
        (s) => s.stage === "active" && s.leadThreadId === event.threadId,
      );
      const c = cards.length === 1 ? cards[0] : cards.find((s) => s.meta?.lastRun === item.runId);
      if (!c || c.ask) return;
      yield* executor.nativeQuestion(c, event.threadId, item);
      return;
    }
    if (event.type === "runtime-request.updated" && event.payload.status !== "pending") {
      for (const c of yield* store.list(event.threadId)) {
        if (c.ask?.id === event.payload.id)
          yield* store
            .change({ kind: "answered", input: { id: c.id } }, (s, at) =>
              s.ask?.gate === "approve" &&
              event.payload.decision === "decline" &&
              Model.currentStep(s.steps)?.gate === "ship"
                ? Model.holdShip(s, at)
                : { ...s, ask: null },
            )
            .pipe(Effect.flatMap(executor.settlePending));
      }
    }
    yield* progress.observe(event);
  });
  yield* Stream.runForEach(engine.streamReactorEvents("withTurnItems"), (event) =>
    observe(event).pipe(Effect.catchCause(Effect.logWarning)),
  ).pipe(Effect.catchCause(Effect.logWarning), Effect.forkScoped);
  const updates = yield* PubSub.subscribe(store.changes);
  const scope = yield* Effect.scope;
  const watching = new Set<string>();
  const monitor = Effect.fnUntraced(function* (card: Model.State) {
    if (!card.meta?.merges?.some(pending) || watching.has(card.id)) return;
    watching.add(card.id);
    yield* Effect.gen(function* () {
      while (true) {
        yield* Effect.sleep("1 minute");
        const latest = yield* store.get(card.id, true);
        if (!latest.meta?.merges?.some(pending)) return;
        yield* merge.settlePending(latest).pipe(Effect.catchCause(Effect.logWarning));
      }
    }).pipe(
      Effect.catchCause(Effect.logWarning),
      Effect.ensuring(Effect.sync(() => watching.delete(card.id))),
      Effect.forkIn(scope),
    );
  });
  yield* store
    .recover()
    .pipe(
      Effect.flatMap(executor.recover),
      Effect.catchCause(Effect.logWarning),
      Effect.forkScoped,
    );
  yield* Stream.fromSubscription(updates).pipe(
    Stream.runForEach((event) =>
      Effect.gen(function* () {
        if (event.threadId) yield* guard(event.threadId);
        for (const id of event.ids ?? []) {
          const current = yield* store.get(id, true);
          yield* monitor(current);
          if (current.leadThreadId) yield* guard(current.leadThreadId);
          for (const role of current.roles)
            if (role.threadId && !current.meta?.remote?.[role.taskId ?? ""])
              yield* guard(role.threadId);
          if (
            current.leadThreadId &&
            (current.meta?.wake?.kind === "merge" ||
              current.meta?.wake?.kind === "steps" ||
              (current.meta?.unrecordedEvent?.id.startsWith("merge:") &&
                !current.meta.unrecordedEvent.asked))
          )
            yield* progress.check(current.leadThreadId);
          if (current.meta?.taskFile) yield* files.refresh(id);
        }
      }).pipe(Effect.catchCause(Effect.logWarning)),
    ),
    Effect.forkScoped,
  );
  return { store, agent, executor, io, caller, tools, merge, refresh, files, progress };
});
export type Service = Effect.Success<typeof make>;
export const layer = Layer.effect(Runtime, make);
