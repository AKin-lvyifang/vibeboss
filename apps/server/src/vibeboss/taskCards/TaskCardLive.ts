import { isSuperAgent } from "@t3tools/contracts/vibebossSuperAgent";
import { commandIndicatesFailure } from "@t3tools/shared/toolOutput";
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
import { ProjectService } from "../../project/ProjectService.ts";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import { RemoteDelegation } from "../../peer/RemoteDelegation.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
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
export function ownerText(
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
  const tasks = yield* Tasks.make().pipe(Effect.orDie);
  const { store, agent } = tasks;
  const environmentId = yield* (yield* ServerEnvironment).getEnvironmentId;
  const threads = yield* ThreadManagementService;
  const engine = yield* OrchestratorV2;
  const remote = yield* RemoteDelegation;
  const projects = yield* ProjectService;
  const providers = yield* ProviderRegistry;
  const settings = yield* ServerSettingsService;
  const demo = yield* Demo.make;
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
  const origin = Effect.fn("TaskCardLive.origin")(function* (threadId: ThreadId, recent = false) {
    const t = yield* shell(threadId);
    const runId = t.activeRunId ?? t.latestRunId;
    const records = yield* threads.getThreadRecords(threadId, ["messages"], {
      messageRoles: ["user"],
      ...(runId && !recent ? { messageRunIds: [runId] } : { recentMessageLimit: 40 }),
    });
    const messages: Model.Source[] = records.messages.flatMap((m) => {
      const text = ownerText(m);
      return text
        ? [
            {
              environmentId,
              threadId,
              messageId: m.id,
              text,
              attachments: m.attachments,
              ...(m.runId ? { runId: m.runId } : {}),
            },
          ]
        : [];
    });
    return { messages };
  }, Effect.mapError(failed));
  const prepare = Effect.fn("TaskCardLive.prepare")(function* (
    card: Model.State,
    id: string,
    override?: string,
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
    yield* threads.sendToThread({
      projectId: thread.projectId,
      commandId,
      threadId: m.threadId,
      messageId: MessageId.make(m.id),
      text: m.text,
      attachments: m.attachments ?? [],
      mode: "auto",
      createdBy: m.user ? "user" : "agent",
      creationSource: "server",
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
  const refresh = Effect.fn("TaskCardLive.prRefresh")(function* (threadId: ThreadId) {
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
        link.snapshot?.state === "merged",
      );
    }
  });
  const files = yield* Files.make(store, environmentId);
  const io: Actions.Ports = {
    recoverFile: files.deliver,
    pr: (c, op) => merge.pr(c, op),
    cancelMerge: (c) => merge.cancelMerge(c),
    refresh,
    environmentId,
    prepare,
    send,
    origin,
    record,
    stop,
    running: (threadId) => shell(threadId).pipe(Effect.map((t) => t.activeRunId ?? null)),
    superThread: host,
    projects: projects.listShells().pipe(Effect.mapError(failed)),
    versions: (threadId) =>
      demo.versions({ threadId }).pipe(
        Effect.map((r) =>
          r.versions.map((v) => ({
            threadId,
            versionId: v.id,
            label: (v.title ?? String(v.seq)).slice(0, 60),
          })),
        ),
        Effect.mapError(failed),
      ),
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
  const { stateDir } = yield* ServerConfig;
  const guardDir = stateDir + "/vibeboss/agent-cli-guard/cards";
  const guard = Effect.fn("TaskCardLive.guard")(function* (id: ThreadId, remote = false) {
    const path = mergeMarker(stateDir, id);
    const choice = remote ? "carded" : (yield* store.thread(id)).choice;
    const active =
      remote ||
      choice === "asking" ||
      (choice === "carded" &&
        (yield* store.list(id)).some((c) => c.stage === "active" || c.stage === "waiting"));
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
          link.snapshot?.state === "merged",
        );
      return;
    }
    if (
      event.type === "run.updated" &&
      ["completed", "failed", "interrupted", "cancelled", "waiting"].includes(event.payload.status)
    ) {
      for (const c of yield* store.list(event.threadId)) {
        if (
          c.leadThreadId === event.threadId &&
          c.lead?.running &&
          (!c.meta?.lastRun || c.meta.lastRun === event.payload.id)
        )
          yield* store.change({ kind: "role", input: { id: c.id } }, (s) => ({
            ...s,
            lead: { ...s.lead, running: false },
          }));
      }
      return;
    }
    if (event.type === "subagent.updated") {
      const task = event.payload;
      if (task.origin !== "app_owned") return;
      const owner = yield* store.owner(task.id);
      const state =
        task.status === "completed"
          ? "done"
          : task.status === "failed"
            ? "failed"
            : task.status === "cancelled" || task.status === "interrupted"
              ? "stopped"
              : "running";
      if (!owner) return yield* store.endDeferred(event.threadId, task.id, state);
      const c = yield* store.get(owner.id);
      if (c.roles.some((r) => r.taskId === task.id && r.state !== state))
        yield* store.change({ kind: "role", input: { id: c.id } }, (s) => ({
          ...s,
          roles: s.roles.map((r) => (r.taskId === task.id ? { ...r, state } : r)),
        }));
      return;
    }
    if (event.type === "turn-item.updated") {
      const item = event.payload;
      if (
        item.type === "command_execution" &&
        item.status === "completed" &&
        !commandIndicatesFailure(item) &&
        isCommit(item.input)
      ) {
        yield* tools.automatic(yield* caller(event.threadId));
        return;
      }
      if (item.type !== "user_input_request" && item.type !== "approval_request") return;
      if (item.status === "completed" || item.status === "failed") return;
      const cards = (yield* store.list(event.threadId)).filter(
        (s) => s.stage === "active" && s.leadThreadId === event.threadId,
      );
      const c = cards.length === 1 ? cards[0] : cards.find((s) => s.meta?.lastRun === item.runId);
      if (!c || c.ask) return;
      const question = item.type === "user_input_request" ? item.questions[0] : undefined;
      if (item.type === "user_input_request" && item.questions.length !== 1) return;
      const changed = yield* store.change(
        { kind: "nativeQuestion", input: { id: c.id } },
        (s, at) => ({
          ...s,
          meta: {
            ...s.meta,
            runtime: {
              threadId: event.threadId,
              requestId: item.requestId,
              ...(question ? { questionId: question.id } : {}),
            },
          },
          ask: {
            id: item.requestId,
            askedAt: at,
            gate: question ? "question" : "approve",
            question: question?.question.slice(0, 300) ?? null,
            ...(item.type === "approval_request" && item.prompt
              ? { code: item.prompt.slice(0, 6000) }
              : {}),
            options: question
              ? question.options.slice(0, 12).map((o, n) => ({
                  id: "o" + n,
                  label: o.label.slice(0, 40),
                  role: "secondary" as const,
                }))
              : [
                  { id: "approve", role: "primary" },
                  { id: "reject", role: "secondary" },
                ],
          },
          unread: true,
        }),
      );
      yield* executor.notify(changed);
      return;
    }
    if (event.type === "runtime-request.updated" && event.payload.status !== "pending") {
      for (const c of yield* store.list(event.threadId)) {
        if (c.ask?.id === event.payload.id)
          yield* store.change({ kind: "answered", input: { id: c.id } }, (s) => ({
            ...s,
            ask: null,
          }));
      }
    }
  });
  yield* Stream.runForEach(engine.streamReactorEvents("withTurnItems"), (event) =>
    observe(event).pipe(Effect.catchCause(Effect.logWarning)),
  ).pipe(Effect.catchCause(Effect.logWarning), Effect.forkScoped);
  yield* store
    .recover()
    .pipe(
      Effect.flatMap(executor.recover),
      Effect.catchCause(Effect.logWarning),
      Effect.forkScoped,
    );
  const updates = yield* PubSub.subscribe(store.changes);
  yield* Stream.fromSubscription(updates).pipe(
    Stream.runForEach((event) =>
      Effect.gen(function* () {
        if (event.threadId) yield* guard(event.threadId);
        for (const id of event.ids ?? []) {
          const current = yield* store.get(id, true);
          if (current.leadThreadId) yield* guard(current.leadThreadId);
          for (const role of current.roles)
            if (role.threadId && !current.meta?.remote?.[role.taskId ?? ""])
              yield* guard(role.threadId);
          if (current.meta?.taskFile) yield* files.refresh(id);
        }
      }).pipe(Effect.catchCause(Effect.logWarning)),
    ),
    Effect.forkScoped,
  );
  return { store, agent, executor, caller, tools, merge, refresh, files };
});
export type Service = Effect.Success<typeof make>;
export const layer = Layer.effect(Runtime, make);

export function isCommit(input: unknown) {
  const cmd =
    typeof input === "string"
      ? input
      : input && typeof input === "object" && "command" in input
        ? input.command
        : undefined;
  return (
    typeof cmd === "string" &&
    /(?:^|&&|;|\n)\s*git\s+(?:(?:-C|-c)\s+\S+\s+)*commit(?:\s|$)/u.test(cmd) &&
    !cmd.includes("--dry-run")
  );
}
