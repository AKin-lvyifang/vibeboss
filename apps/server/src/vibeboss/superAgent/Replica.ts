import { EnvironmentId, IsoDateTime, MessageId, PositiveInt } from "@t3tools/contracts/baseSchemas";
import { SuperAgentHost, SuperAgentState } from "@t3tools/contracts/vibebossSuperAgent";
import {
  TaskCardDecision,
  TaskCardSize,
  TaskCardSummary,
} from "@t3tools/contracts/vibebossTaskCards";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import * as SqlClient from "effect/sql/SqlClient";
import * as Memory from "../ProjectMemory.ts";
import { json } from "../SyncStore.ts";
import type * as Host from "./Host.ts";
import { threadId } from "./Identity.ts";
import * as Notices from "./CardNotices.ts";
import * as Prefs from "../taskCards/TaskCardPreferences.ts";
import * as Profile from "./Profile.ts";

export type Local = Effect.Success<ReturnType<typeof Host.make>>;
const fields = [
  "id",
  "number",
  "projectTitle",
  "title",
  "status",
  "activity",
  "updatedAt",
] as const;
const Card = Schema.Struct({
  ...Struct.pick(TaskCardSummary.fields, fields),
  decisionCount: Schema.optionalKey(PositiveInt),
  latestDecisions: Schema.optionalKey(
    Schema.Array(Schema.Struct(Struct.pick(TaskCardDecision.fields, ["id", "text"]))),
  ),
});
export type Card = typeof Card.Type;
export const Message = Schema.Struct({
  ordinal: PositiveInt,
  id: MessageId,
  role: Schema.Literals(["user", "assistant"]),
  text: Schema.String,
  createdAt: IsoDateTime,
});
export const Snapshot = Schema.Struct({
  host: SuperAgentHost,
  firstOpenedAt: IsoDateTime,
  ...Struct.pick(SuperAgentState.fields, [
    "robot",
    "robotChosen",
    "autoStart",
    "modelSelection",
    "setup",
  ]),
  log: Schema.optionalKey(Profile.ProfileLog),
  current: Schema.String,
  decisions: Schema.String,
  pendingMerge: Schema.optionalKey(Schema.String),
  recent: Schema.Array(Message).check(Schema.isMaxLength(20)),
  cleared: Schema.NullOr(MessageId),
});
export type Snapshot = typeof Snapshot.Type;
export const Replica = Schema.Struct({
  from: EnvironmentId,
  to: EnvironmentId,
  label: Schema.String,
  seq: PositiveInt,
  receivedAt: Schema.optionalKey(IsoDateTime),
  preferences: Schema.optionalKey(Prefs.Edits),
  notices: Schema.optionalKey(Notices.Notices),
  acks: Schema.optionalKey(Notices.Acks),
  reverse: Schema.Boolean,
  cards: Schema.Array(Card),
  retired: Schema.optionalKey(Schema.Boolean),
  finished: Schema.optionalKey(Schema.Array(TaskCardSize)),
  snapshot: Schema.NullOr(Snapshot),
});
export type Replica = typeof Replica.Type;
function wins(candidate: SuperAgentHost, current: SuperAgentHost | null) {
  return (
    !current ||
    candidate.epoch > current.epoch ||
    (candidate.epoch === current.epoch && candidate.environmentId < current.environmentId)
  );
}
const decodeOwner = Schema.decodeEffect(Schema.fromJsonString(SuperAgentHost));
const decode = Schema.decodeEffect(Schema.fromJsonString(Replica));

export const messages = Effect.fn("SuperAgent.messages")(function* (
  host: {
    engine: import("../../orchestration-v2/Orchestrator.ts").OrchestratorV2["Service"];
    projections: import("../../orchestration-v2/ProjectionStore.ts").ProjectionStoreV2["Service"];
    isAuto: (id: MessageId) => Effect.Effect<boolean>;
    local: Pick<import("./SuperAgent.ts").Host, "label">;
  },
  limit: number,
  currentId?: MessageId,
) {
  let skip =
    currentId && (yield* host.projections.getMessagesById(threadId, [currentId])).has(currentId);
  const label = yield* host.local.label;
  const newest: (typeof Message.Type)[] = [];
  let beforePosition = Number.POSITIVE_INFINITY;
  let cleared: MessageId | null = null;
  let bytes = 0;
  outer: while (newest.length < limit) {
    const page = yield* host.engine.getTimelinePage(threadId, {
      view: "messages",
      beforePosition,
      limit,
    });
    for (const { item } of page.items.toReversed()) {
      if (item.type !== "user_message" && item.type !== "assistant_message") continue;
      if (item.type === "assistant_message" && item.streaming) continue;
      if (skip) {
        if (item.messageId === currentId) skip = false;
        continue;
      }
      const image =
        item.type === "user_message" && item.attachments.some((a) => a.type === "image");
      const files =
        item.type === "user_message"
          ? item.attachments
              .filter((a) => a.type === "file")
              .map((a) => "（文件 " + a.name + " 在" + label + "电脑上）")
              .join("")
          : "";
      if (item.text.trim() || image || files) {
        const row = {
          ordinal: item.ordinal,
          id: item.messageId,
          role: item.type === "user_message" ? ("user" as const) : ("assistant" as const),
          text: item.text.slice(0, 200000) + (image ? "（图片在" + label + "电脑上）" : "") + files,
          createdAt: DateTime.formatIso(item.startedAt ?? item.updatedAt),
        };
        bytes += Buffer.byteLength(json(row)) + 1;
        if (bytes > 4 * 1024 * 1024) break outer;
        newest.push(row);
      }
      if (
        item.type === "user_message" &&
        item.freshContext &&
        !(yield* host.isAuto(item.messageId))
      ) {
        cleared = item.messageId;
        break outer;
      }
      if (newest.length === limit) break outer;
    }
    if (!page.hasEarlier || !page.items.length) break;
    beforePosition = page.items[0]!.position;
  }
  return { recent: newest.reverse(), cleared };
});
export const make = Effect.fn("SuperAgent.replica")(function* (
  host: Local,
  executor: import("../taskCards/TaskCardActions.ts").Actions | undefined,
  pairs: () => readonly import("../SyncModel.ts").Pair[],
) {
  const notices = yield* Notices.make(host, executor);
  const sql = yield* SqlClient.SqlClient;
  const { environmentId: self } = host.local;
  const folder = yield* Memory.folderOf(host.root);
  const fs = yield* Effect.context<
    import("effect/FileSystem").FileSystem | import("effect/Path").Path
  >();
  const snapshotFor = Effect.fn("SuperAgent.snapshot")(function* (onlyHost: boolean) {
    const state = yield* host.agent.state;
    if (!state.host || (onlyHost && state.host.environmentId !== self)) return null;
    const pending = yield* sql<{
      merge: string;
    }>`SELECT json_extract(pending,'$.merge') AS merge FROM vibeboss_super_agent_peer WHERE json_extract(pending,'$.merge')<>''`;
    return {
      host: state.host,
      ...(pending.length ? { pendingMerge: pending.map((r) => r.merge).join("\n") } : {}),
      firstOpenedAt: state.firstOpenedAt ?? state.host.claimedAt,
      ...Struct.pick(state, ["modelSelection", "robot", "robotChosen", "autoStart"]),
      // A synthetic copy on a computer that has never been host has no setup to resume.
      ...(onlyHost ? { setup: state.setup } : {}),
      log: yield* host.profile.exportLog,
      current: (yield* Memory.readOptional(folder, "current.md")) ?? "",
      decisions: (yield* Memory.readOptional(folder, "decisions.md")) ?? "",
      ...((yield* host.engine.getThreadShell(threadId))
        ? yield* messages(host, 20)
        : { recent: [], cleared: null }),
    } satisfies Snapshot;
  }, Effect.provide(fs));
  const snapshot = snapshotFor(true);
  const localSnapshot = snapshotFor(false);
  const retired = Effect.fn("SuperAgent.retired")(function* (peer: EnvironmentId) {
    const [row] = yield* sql<{
      previous: string | null;
    }>`SELECT json_extract(pending,'$.retired') AS previous FROM vibeboss_super_agent_peer WHERE peer=${peer}`;
    return row?.previous ? yield* decodeOwner(row.previous) : null;
  }, Effect.mapError(Profile.failed));
  const send = Effect.fn("SuperAgent.sendCopy")(function* (
    peer: EnvironmentId,
    reverse: boolean,
    tasks = false,
  ) {
    const [seq] = yield* sql<{
      sent: number;
    }>`INSERT INTO vibeboss_super_agent_peer(peer,sent) VALUES(${peer},1)
      ON CONFLICT(peer) DO UPDATE SET sent=sent+1 RETURNING sent`;
    const cards = yield* host.store.forAgent;
    return {
      from: self,
      to: peer,
      label: yield* host.local.label,
      seq: seq!.sent,
      reverse,
      cards: cards
        .filter((c) => c.status !== "done" && c.status !== "dropped")
        .map((c) => Struct.pick(c, [...fields, "decisionCount", "latestDecisions"])),
      snapshot: yield* snapshot,
      retired: !!(yield* retired(peer)),
      finished: yield* host.store.finished,
      ...(tasks
        ? {
            preferences: yield* host.store.edits,
            notices: yield* notices.pending,
            acks: yield* notices.receipts(peer),
          }
        : {}),
    } satisfies Replica;
  }, Effect.mapError(Profile.failed));
  const copy = Effect.fn("SuperAgent.copy")(function* (peer: EnvironmentId) {
    const [row] = yield* sql<{
      replica: string | null;
    }>`SELECT replica FROM vibeboss_super_agent_peer WHERE peer=${peer}`;
    return row?.replica ? yield* decode(row.replica) : null;
  }, Effect.mapError(Profile.failed));
  const accept = Effect.fn("SuperAgent.accept")(
    function* (incoming: Replica, linkedAt?: string) {
      const { from, to, seq, snapshot } = incoming;
      if (to !== self || from === self || (snapshot && snapshot.host.environmentId !== from))
        return yield* Profile.error("conflict", "主机编号不匹配。");
      const previous = yield* copy(from);
      const rows = yield* sql`INSERT INTO vibeboss_super_agent_peer(peer,received,replica,linked_at)
        VALUES(${from},${seq},${json({ ...incoming, receivedAt: DateTime.formatIso(yield* DateTime.now) })},${linkedAt ?? null}) ON CONFLICT(peer) DO UPDATE SET
        received=excluded.received,replica=excluded.replica,linked_at=excluded.linked_at
        WHERE received<excluded.received RETURNING peer`;
      if (!rows.length) return;
      if (incoming.acks) yield* notices.remember(self, incoming.acks);
      if (incoming.preferences?.length) {
        const edits = Prefs.receive(incoming.preferences, pairs(), from, self);
        if (edits.length) yield* host.store.mergeSettings(edits, self);
      }
      if (json(previous?.finished ?? []) !== json(incoming.finished ?? []))
        yield* host.store.notify({ level: true });
      const state = yield* host.agent.state;
      if (state.handover?.phase === "preparing") return;
      if (snapshot && wins(snapshot.host, state.host)) {
        if (state.host?.environmentId === self && state.threadId === threadId)
          yield* sql`UPDATE vibeboss_super_agent_peer SET pending=json_set(COALESCE(pending,'{}'),'$.retired',json(${json(state.host)})) WHERE peer=${from}`;
        yield* host.agent.update((s) => ({
          ...Struct.omit(s, ["handover"]),
          host: snapshot.host,
          firstOpenedAt: snapshot.firstOpenedAt,
          threadId: null,
          projectId: null,
          hostUncertain: false,
        }));
      } else if (state.hostUncertain && (!snapshot || snapshot.host.epoch <= state.host!.epoch)) {
        yield* host.agent.update((s) => ({ ...s, hostUncertain: false }));
      }
      return incoming;
    },
    sql.withTransaction,
    host.admission,
    (effect) =>
      effect.pipe(
        Effect.tap((incoming) =>
          incoming?.notices
            ? notices.deliver(incoming).pipe(Effect.catch(Effect.logWarning))
            : Effect.void,
        ),
        Effect.asVoid,
      ),
    Effect.mapError(Profile.failed),
  );
  return {
    send,
    accept,
    copy,
    snapshot,
    localSnapshot,
    retired,
    told: notices.told,
    deliver: notices.deliver,
  };
});
