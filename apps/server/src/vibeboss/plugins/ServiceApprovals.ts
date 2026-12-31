import {
  CommandId,
  NodeId,
  RuntimeRequestId,
  type ThreadId,
  type ProviderSessionId,
} from "@t3tools/contracts/baseSchemas";
import type { ProviderApprovalDecision } from "@t3tools/contracts/providerPolicy";
import type {
  OrchestrationV2ExecutionNode,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type { ServiceListing } from "@t3tools/contracts/vibebossServicePlugins";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";

const Tool = Schema.Struct({
  name: Schema.String,
  description: Schema.optionalKey(Schema.String),
  annotations: Schema.optionalKey(
    Schema.Struct({
      destructiveHint: Schema.optionalKey(Schema.Boolean),
      readOnlyHint: Schema.optionalKey(Schema.Boolean),
    }),
  ),
});
type Details = typeof Tool.Type;
type Level = "always" | "write" | "read";
const decodeTools = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ result: Schema.Struct({ tools: Schema.Array(Tool) }) })),
);
const decode = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      method: Schema.String,
      id: Schema.optionalKey(Schema.Union([Schema.Number, Schema.String])),
      params: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
    }),
  ),
);
const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
export const serviceRequest = (body: Uint8Array) =>
  Option.getOrUndefined(decode(new TextDecoder().decode(body)));
export const isServiceApproval = (id: string) => id.startsWith("service-approval:");
export const validServiceDecision = (id: string, decision: ProviderApprovalDecision | undefined) =>
  decision === "decline" ||
  decision === "cancel" ||
  decision === "accept" ||
  (decision === "acceptForSession" && id.startsWith("service-approval:write:"));

export function serviceLevel(
  plugin: ServiceListing,
  name: string,
  hints?: Details["annotations"],
): Level {
  const { always, write, read } = plugin.actions;
  if (always.includes(name) || hints?.destructiveHint === true) return "always";
  if (write.includes(name)) return "write";
  if (read.includes(name) || hints?.readOnlyHint === true) return "read";
  return hints?.destructiveHint === false ? "write" : "always";
}
const hideSecrets = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(hideSecrets);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k,
        /^(?:authorization|password|secret|access[_-]?token|refresh[_-]?token|token|api[_-]?key|client[_-]?secret|cookie)$/i.test(
          k,
        )
          ? "[redacted]"
          : hideSecrets(v),
      ]),
    );
  return value;
};
type Pending = {
  threadId: ThreadId;
  sessionId: ProviderSessionId;
  call: string;
  reply: Deferred.Deferred<ProviderApprovalDecision>;
};
export class ServiceApprovals {
  readonly pending = new Map<RuntimeRequestId, Pending>();
  readonly grants = new Map<string, Set<string>>();
  readonly details = new Map<string, Map<string, Details>>();
  readonly plugins = new Map<string, ServiceListing>();
  reset(name: string, plugin?: ServiceListing) {
    this.grants.delete(name);
    this.details.delete(name);
    if (plugin) this.plugins.set(name, plugin);
    else this.plugins.delete(name);
  }
  operations(plugin: ServiceListing, server: string) {
    const details = this.details.get(server);
    return [
      ...new Set([
        ...plugin.actions.always,
        ...plugin.actions.write,
        ...plugin.actions.read,
        ...(details?.keys() ?? []),
      ]),
    ].map((name) => {
      const tool = details?.get(name);
      return {
        name,
        level: serviceLevel(plugin, name, tool?.annotations),
        ...(tool?.description ? { description: tool.description } : {}),
      };
    });
  }
  observe(name: string, raw: string) {
    const entries = this.details.get(name) ?? new Map<string, Details>();
    for (const line of raw.startsWith("{")
      ? [raw]
      : raw
          .split(/\r?\n/u)
          .filter((s) => s.startsWith("data:"))
          .map((s) => s.slice(5).trim())) {
      const message = Option.getOrUndefined(decodeTools(line));
      if (!message) continue;
      for (const item of message.result.tools) entries.set(item.name, item);
      this.details.set(name, entries);
    }
  }
  respond(input: {
    threadId: ThreadId;
    requestId: RuntimeRequestId;
    providerSessionId: ProviderSessionId;
    decision?: ProviderApprovalDecision;
  }) {
    const { requestId, decision } = input;
    const pending = this.pending.get(requestId);
    if (
      !pending ||
      pending.threadId !== input.threadId ||
      pending.sessionId !== input.providerSessionId ||
      !decision ||
      !validServiceDecision(requestId, decision)
    )
      return Effect.succeed(false);
    return Deferred.succeed(pending.reply, decision);
  }
}
export const makeServiceApprovalHandler = Effect.fn("ServiceApprovals.make")(function* (
  state: ServiceApprovals,
) {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const sink = yield* EventSink.EventSinkV2;
  const ids = yield* IdAllocator.IdAllocatorV2;
  return Effect.fn("ServiceApprovals.authorize")(function* (input: {
    threadId: ThreadId;
    server: string;
    version: string;
    session?: string | undefined;
    message: NonNullable<ReturnType<typeof serviceRequest>>;
    timeout?: number;
  }) {
    const { threadId, server, version, message } = input;
    const plugin = state.plugins.get(server);
    if (!plugin) return false;
    const call = (id: unknown) => encode([threadId, server, input.session, id]);
    if (message.method === "notifications/cancelled") {
      for (const pending of state.pending.values()) {
        if (pending.call === call(message.params?.requestId)) {
          yield* Deferred.succeed(pending.reply, "cancel");
          return false;
        }
      }
      return true;
    }
    if (message.method !== "tools/call")
      return [
        "initialize",
        "notifications/initialized",
        "ping",
        "server/discover",
        "tools/list",
      ].includes(message.method);
    const tool = message.params?.name;
    if (typeof tool !== "string" || !tool || message.id === undefined) return false;
    const level = serviceLevel(plugin, tool, state.details.get(server)?.get(tool)?.annotations);
    if (level === "read") return true;
    const key = encode([threadId, plugin.id, version, tool]);
    const grants = state.grants.get(server) ?? new Set<string>();
    if (level === "write" && grants.has(key)) return true;
    state.grants.set(server, grants);
    const afterSequence = yield* sink.latestSequence({ threadId });
    const data = yield* projections.getThreadRecords(
      threadId,
      ["runs", "providerThreads", "providerTurns"],
      { runStatuses: ["running", "waiting"] },
    );
    const run = data.runs.findLast((r) => r.providerThreadId !== null);
    const provider = data.providerThreads.find((t) => t.id === run?.providerThreadId);
    const sessionId = provider?.providerSessionId;
    if (!run || !provider || !sessionId || data.thread.archivedAt || data.thread.deletedAt)
      return false;
    const turn = data.providerTurns.findLast(
      (t) =>
        t.providerThreadId === provider.id && (t.status === "running" || t.status === "pending"),
    );
    const requestId = RuntimeRequestId.make(
      "service-approval:" + level + ":" + (yield* ids.allocate.event({ threadId })),
    );
    const nodeId = NodeId.make("node:" + requestId);
    const commandId = CommandId.make("command:" + requestId);
    const event = () => ids.allocate.event({ threadId, commandId });
    const reply = yield* Deferred.make<ProviderApprovalDecision>();
    const common = {
      threadId,
      runId: run.id,
      providerThreadId: provider.id,
      providerTurnId: turn?.id ?? null,
      nativeItemRef: null,
    };
    const base = {
      threadId,
      runId: run.id,
      nodeId,
      providerInstanceId: provider.providerInstanceId,
      driver: provider.driver,
    };
    const createdAt = yield* DateTime.now;
    const node: OrchestrationV2ExecutionNode = {
      ...common,
      id: nodeId,
      parentNodeId: turn?.nodeId ?? run.rootNodeId,
      rootNodeId: run.rootNodeId ?? turn?.nodeId ?? nodeId,
      kind: "approval_request",
      status: "waiting",
      countsForRun: false,
      runtimeRequestId: requestId,
      checkpointScopeId: null,
      startedAt: createdAt,
      completedAt: null,
    };
    const request: OrchestrationV2RuntimeRequest = {
      id: requestId,
      nodeId,
      providerTurnId: common.providerTurnId,
      nativeRequestRef: null,
      kind: "permission",
      status: "pending",
      responseCapability: { type: "live", providerSessionId: sessionId },
      createdAt,
      resolvedAt: null,
    };
    const card: OrchestrationV2TurnItem = {
      ...common,
      id: ids.derive.approvalTurnItem({ requestId }),
      type: "approval_request",
      nodeId,
      requestId,
      requestKind: "permission",
      parentItemId: null,
      ordinal: 0,
      status: "waiting",
      title: null,
      startedAt: createdAt,
      updatedAt: createdAt,
      completedAt: null,
      appName: plugin.name.en,
      reason: "service-" + level,
      prompt: tool + " " + encode(hideSecrets(message.params?.arguments ?? {})),
      options: [
        { decision: "decline", label: "Decline" },
        { decision: "accept", label: "Allow" },
        ...(level === "write"
          ? [{ decision: "acceptForSession" as const, label: "Always allow this session" }]
          : []),
      ],
    };
    const publish = Effect.gen(function* () {
      state.pending.set(requestId, { threadId, sessionId, call: call(message.id), reply });
      yield* sink.write({
        events: [
          {
            ...base,
            id: yield* event(),
            occurredAt: createdAt,
            type: "node.updated",
            payload: node,
          },
          {
            ...base,
            id: yield* event(),
            occurredAt: createdAt,
            type: "runtime-request.updated",
            payload: request,
          },
          {
            ...base,
            id: yield* event(),
            occurredAt: createdAt,
            type: "turn-item.updated",
            payload: card,
          },
        ],
      });
    });
    const close = Effect.gen(function* () {
      state.pending.delete(requestId);
      if ((yield* projections.getRuntimeRequest(threadId, requestId))?.status !== "pending") return;
      const now = yield* DateTime.now;
      yield* sink.write({
        events: [
          {
            ...base,
            id: yield* event(),
            occurredAt: now,
            type: "runtime-request.updated",
            payload: { ...request, status: "cancelled", resolvedAt: now },
          },
          {
            ...base,
            id: yield* event(),
            occurredAt: now,
            type: "node.updated",
            payload: { ...node, status: "cancelled", completedAt: now },
          },
          {
            ...base,
            id: yield* event(),
            occurredAt: now,
            type: "turn-item.updated",
            payload: { ...card, status: "cancelled", completedAt: now, updatedAt: now },
          },
        ],
      });
    }).pipe(Effect.ignore);
    const stopped = sink.stream({ threadId, afterSequence }).pipe(
      Stream.filter(
        ({ event: e }) =>
          e.type === "thread.archived" ||
          e.type === "thread.deleted" ||
          (e.type === "runtime-request.updated" &&
            e.payload.id === requestId &&
            ["expired", "cancelled"].includes(e.payload.status)) ||
          (e.type === "run.updated" &&
            e.payload.id === run.id &&
            !["running", "waiting"].includes(e.payload.status)) ||
          (e.type === "turn-item.updated" &&
            e.runId === run.id &&
            e.payload.type === "run_interrupt_request") ||
          (e.type === "provider-session.updated" &&
            e.payload.id === sessionId &&
            ["error", "stopped"].includes(e.payload.status)),
      ),
      Stream.runHead,
      Effect.as("cancel" as const),
    );
    return yield* Effect.gen(function* () {
      yield* publish.pipe(Effect.uninterruptible);
      const answer = yield* Effect.raceFirst(Deferred.await(reply), stopped).pipe(
        Effect.timeoutOption(input.timeout ?? 3_600_000),
      );
      if (
        Option.isNone(answer) ||
        !(answer.value === "accept" || answer.value === "acceptForSession")
      )
        return false;
      const latest = yield* projections.getThreadRecords(threadId, ["runs", "providerThreads"], {
        runStatuses: ["running", "waiting"],
      });
      if (
        latest.thread.archivedAt ||
        latest.thread.deletedAt ||
        !latest.runs.some((r) => r.id === run.id) ||
        !latest.providerThreads.some(
          (p) => p.id === provider.id && p.providerSessionId === sessionId,
        ) ||
        state.grants.get(server) !== grants
      )
        return false;
      if (answer.value === "acceptForSession" && level === "write") grants.add(key);
      return true;
    }).pipe(Effect.ensuring(close));
  });
});
