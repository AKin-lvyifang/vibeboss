import { EnvironmentId, IsoDateTime, MessageId, PositiveInt } from "@t3tools/contracts/baseSchemas";
import { SuperAgentHost, SuperAgentState } from "@t3tools/contracts/vibebossSuperAgent";
import { TaskCardSummary } from "@t3tools/contracts/vibebossTaskCards";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Struct from "effect/Struct";
import * as SqlClient from "effect/sql/SqlClient";
import * as Memory from "../ProjectMemory.ts";
import { json } from "../SyncStore.ts";
import type * as Host from "./Host.ts";
import { threadId } from "./Identity.ts";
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
const Card = Schema.Struct(Struct.pick(TaskCardSummary.fields, fields));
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
  ...Struct.pick(SuperAgentState.fields, ["robot", "robotChosen", "autoStart", "modelSelection"]),
  current: Schema.String,
  decisions: Schema.String,
  recent: Schema.Array(Message).check(Schema.isMaxLength(20)),
  cleared: Schema.NullOr(MessageId),
});
export type Snapshot = typeof Snapshot.Type;
export const Replica = Schema.Struct({
  from: EnvironmentId,
  to: EnvironmentId,
  label: Schema.String,
  seq: PositiveInt,
  reverse: Schema.Boolean,
  cards: Schema.Array(Card),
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
const decode = Schema.decodeEffect(Schema.fromJsonString(Replica));

export const messages = Effect.fn("SuperAgent.messages")(function* (host: Local, limit: number) {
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
      if (item.text.trim()) {
        const row = {
          ordinal: item.ordinal,
          id: item.messageId,
          role: item.type === "user_message" ? ("user" as const) : ("assistant" as const),
          text: item.text.slice(0, 200000),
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
export const make = Effect.fn("SuperAgent.replica")(function* (host: Local) {
  const sql = yield* SqlClient.SqlClient;
  const { environmentId: self } = host.local;
  const folder = yield* Memory.folderOf(host.root);
  const fs = yield* Effect.context<
    import("effect/FileSystem").FileSystem | import("effect/Path").Path
  >();
  const snapshot = Effect.gen(function* () {
    const state = yield* host.agent.state;
    if (state.host?.environmentId !== self) return null;
    return {
      host: state.host,
      firstOpenedAt: state.firstOpenedAt ?? state.host.claimedAt,
      ...Struct.pick(state, ["modelSelection", "robot", "robotChosen", "autoStart"]),
      current: (yield* Memory.readOptional(folder, "current.md")) ?? "",
      decisions: (yield* Memory.readOptional(folder, "decisions.md")) ?? "",
      ...(yield* messages(host, 20)),
    } satisfies Snapshot;
  }).pipe(Effect.provide(fs));
  const send = Effect.fn("SuperAgent.sendCopy")(function* (peer: EnvironmentId, reverse: boolean) {
    const [seq] = yield* sql<{
      sent: number;
    }>`INSERT INTO vibeboss_super_agent_peer(peer,sent) VALUES(${peer},1)
      ON CONFLICT(peer) DO UPDATE SET sent=sent+1 RETURNING sent`;
    const list = yield* host.store.subscribe().pipe(Stream.runHead);
    const cards = Option.isSome(list) && list.value.kind === "snapshot" ? list.value.cards : [];
    return {
      from: self,
      to: peer,
      label: yield* host.local.label,
      seq: seq!.sent,
      reverse,
      cards: cards
        .filter((c) => c.status !== "done" && c.status !== "dropped")
        .map((c) => Struct.pick(c, fields)),
      snapshot: yield* snapshot,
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
      const rows = yield* sql`INSERT INTO vibeboss_super_agent_peer(peer,received,replica,linked_at)
        VALUES(${from},${seq},${json(incoming)},${linkedAt ?? null}) ON CONFLICT(peer) DO UPDATE SET
        received=excluded.received,replica=excluded.replica,linked_at=excluded.linked_at
        WHERE received<excluded.received RETURNING peer`;
      if (!rows.length) return;
      const state = yield* host.agent.state;
      if (state.handover?.phase === "preparing") return;
      if (snapshot && wins(snapshot.host, state.host)) {
        yield* sql`UPDATE vibeboss_super_agent_peer SET pending=NULL WHERE peer=${from}`;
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
    },
    sql.withTransaction,
    host.admission,
    Effect.mapError(Profile.failed),
  );
  return { send, accept, copy, snapshot };
});
