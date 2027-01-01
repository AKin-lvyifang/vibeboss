import { EnvironmentId, PositiveInt, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import { SuperAgentHost, type SuperAgentError } from "@t3tools/contracts/vibebossSuperAgent";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Struct from "effect/Struct";
import * as SqlClient from "effect/sql/SqlClient";
import { id, json, now } from "../SyncStore.ts";
import { threadId, projectId } from "./Identity.ts";
import * as Profile from "./Profile.ts";
import type * as Replica from "./Replica.ts";
import * as Transfer from "./Transfer.ts";

const Move = Schema.Struct({
  from: EnvironmentId,
  to: EnvironmentId,
  label: Schema.String,
  moveId: TrimmedNonEmptyString,
  offline: Schema.Boolean,
  alone: Schema.optionalKey(Schema.Boolean),
  expectedEpoch: PositiveInt,
});
type Move = typeof Move.Type;
export const Request = Schema.Struct({
  move: Move,
  action: Schema.Literals(["prepare", "commit", "query", "cancel"]),
  detail: Schema.optionalKey(Schema.String),
});
type Request = typeof Request.Type;
const Decision = Schema.Struct({
  cancelPending: Schema.optionalKey(Schema.Boolean),
  move: Move,
  phase: Schema.Literals(["asking", "offered", "ready", "committed", "failed"]),
  host: Schema.optionalKey(SuperAgentHost),
  detail: Schema.optionalKey(Schema.String),
});
type Decision = typeof Decision.Type;
export const Reply = Schema.Struct({
  decision: Decision,
  transfer: Schema.optionalKey(Transfer.Transfer),
});
type Send = (request: Request) => Effect.Effect<typeof Reply.Type, SuperAgentError>;
const decode = Schema.decodeEffect(Schema.fromJsonString(Decision));
const conflict = () => Profile.error("conflict", "主机已变化，请刷新后重试。");
const missing = "交接未完成，请重新设置主机。";
const pending = () => Profile.error("unavailable", "正在确认交接结果，请等待两台电脑重新连接。");
export const make = Effect.fn("SuperAgent.move")(function* (
  host: Replica.Local,
  store: Effect.Success<ReturnType<typeof Replica.make>>,
  send: Send,
  probe: (
    peer: EnvironmentId,
    takeover: boolean,
  ) => Effect.Effect<
    { snapshot: Replica.Snapshot | null; offline: boolean; alone: boolean },
    SuperAgentError
  >,
) {
  const self = host.local.environmentId;
  const { agent } = host;
  const scope = yield* Effect.scope;
  const sql = yield* SqlClient.SqlClient;
  const { stage, supplement, append } = yield* Transfer.make(host);
  const serial = (yield* Semaphore.make(1)).withPermits(1);
  const read = Effect.fn("SuperAgent.readMove")(function* (peer: EnvironmentId) {
    const [row] = yield* sql<{
      decision: string | null;
    }>`SELECT decision FROM vibeboss_super_agent_peer WHERE peer=${peer}`;
    return row?.decision ? yield* decode(row.decision) : null;
  }, Effect.mapError(Profile.failed));
  const save = (value: Decision) => {
    const peer = value.move.from === self ? value.move.to : value.move.from;
    return sql`INSERT INTO vibeboss_super_agent_peer(peer,decision) VALUES(${peer},${json(value)})
      ON CONFLICT(peer) DO UPDATE SET decision=excluded.decision`;
  };
  const failed = Effect.fn("SuperAgent.abortMove")(
    function* (move: Move, detail: string, cancelPending = false) {
      const target = move.from === self;
      const known = yield* read(target ? move.to : move.from);
      if (!known || known.move.moveId !== move.moveId) return yield* conflict();
      if (known.phase === "committed" || known.phase === "failed") return known;
      const decision = { phase: "failed" as const, move, detail, cancelPending };
      yield* save(decision);
      if (target)
        yield* sql`UPDATE vibeboss_super_agent_peer SET pending=NULL WHERE peer=${move.to}`;
      yield* agent.update((s) => ({ ...s, handover: { phase: "failed", to: move.label, detail } }));
      return decision;
    },
    sql.withTransaction,
    Effect.mapError(Profile.failed),
  );
  const offer = Effect.fn("SuperAgent.offer")(
    function* (move: Move) {
      const state = yield* agent.state;
      if (state.host?.environmentId !== self || state.host.epoch !== move.expectedEpoch)
        return yield* conflict();
      const previous = yield* read(move.from);
      if (previous?.move.moveId === move.moveId) {
        if (previous.phase === "offered") return;
        return yield* conflict();
      }
      if (state.handover?.phase === "preparing") return yield* pending();
      yield* save({ move, phase: "offered" });
      yield* agent.update((s) => ({ ...s, handover: { phase: "preparing", to: move.label } }));
    },
    sql.withTransaction,
    host.admission,
    Effect.mapError(Profile.failed),
  );
  // Once admission is closed, wait only for work that was already accepted.
  const idle = host.projections
    .getThreadRecords(threadId, ["runs"], {
      runStatuses: ["queued", "preparing", "starting", "running", "waiting"],
    })
    .pipe(
      Effect.repeat({ while: (r) => r.runs.length > 0, schedule: Schedule.spaced("250 millis") }),
      Effect.timeoutOrElse({
        duration: "2 minutes",
        orElse: () => Effect.fail(Profile.error("unavailable", "它正在回话，说完再换")),
      }),
    );
  const prepare = Effect.fn("SuperAgent.prepareMove")(function* (move: Move) {
    yield* offer(move);
    // Only an uncommitted offer can expire. A ready target must query the durable decision.
    yield* Effect.sleep("3 minutes").pipe(
      Effect.andThen(failed(move, missing)),
      Effect.ignore,
      Effect.forkIn(scope),
    );
    const result = yield* Effect.gen(function* () {
      yield* idle;
      const snapshot = yield* store.snapshot;
      if (!snapshot) return yield* conflict();
      return yield* Transfer.capture(host, snapshot);
    }).pipe(Effect.result);
    if (result._tag === "Failure")
      return { decision: yield* failed(move, Profile.failed(result.failure).detail) };
    return { decision: { move, phase: "offered" as const }, transfer: result.success };
  }, Effect.mapError(Profile.failed));
  const decide = Effect.fn("SuperAgent.decide")(
    function* (request: Request) {
      const { move, action } = request;
      const known = yield* read(move.from);
      if (
        !known ||
        known.move.moveId !== move.moveId ||
        known.move.expectedEpoch !== move.expectedEpoch
      )
        return yield* conflict();
      if (known.phase !== "offered" || action === "query") return known;
      if (action === "cancel") return yield* failed(known.move, request.detail ?? missing);
      const current = (yield* agent.state).host;
      if (
        action !== "commit" ||
        current?.environmentId !== self ||
        current.epoch !== move.expectedEpoch
      )
        return yield* conflict();
      const next = {
        environmentId: move.from,
        label: known.move.label,
        epoch: current.epoch + 1,
        claimedAt: yield* now,
      };
      const decision = { move: known.move, phase: "committed" as const, host: next };
      yield* save(decision);
      yield* sql`UPDATE vibeboss_super_agent_peer SET pending=NULL WHERE peer=${move.from}`;
      yield* agent.update((s) => ({
        ...Struct.omit(s, ["handover"]),
        host: next,
        threadId: null,
        projectId: null,
        hostUncertain: false,
      }));
      return decision;
    },
    sql.withTransaction,
    Effect.mapError(Profile.failed),
  );
  const receive = Effect.fn("SuperAgent.moveRequest")(function* (request: Request) {
    if (request.move.offline) return yield* conflict();
    if (request.action === "prepare") return yield* prepare(request.move);
    return { decision: yield* decide(request) };
  });
  const activate = Effect.fn("SuperAgent.activate")(
    function* (move: Move, decision: Decision) {
      const next = decision.host;
      const staged = yield* read(move.to);
      if (
        decision.move.moveId !== move.moveId ||
        !next ||
        next.environmentId !== self ||
        next.epoch !== move.expectedEpoch + 1 ||
        staged?.phase !== "ready" ||
        staged.move.moveId !== move.moveId
      )
        return yield* conflict();
      yield* save(decision);
      return yield* agent.update((s) => ({
        ...Struct.omit(s, ["handover"]),
        host: next,
        threadId,
        projectId,
        hostUncertain: move.offline && !move.alone,
      }));
    },
    sql.withTransaction,
    Effect.mapError(Profile.failed),
  );
  const finish = Effect.fn("SuperAgent.finish")(function* (move: Move, query: boolean) {
    if (move.offline)
      return yield* activate(move, {
        move,
        phase: "committed",
        host: {
          environmentId: self,
          label: move.label,
          claimedAt: yield* now,
          epoch: move.expectedEpoch + 1,
        },
      });
    let { decision } = yield* send({ action: query ? "query" : "commit", move }).pipe(
      Effect.mapError(pending),
    );
    if (query && decision.phase === "offered")
      ({ decision } = yield* send({ action: "commit", move }).pipe(Effect.mapError(pending)));
    if (decision.phase === "failed") {
      yield* failed(move, decision.detail ?? missing);
      return yield* Profile.error("unavailable", decision.detail ?? missing);
    }
    if (decision.phase !== "committed") return yield* pending();
    return yield* activate(move, decision);
  });
  const ready = Effect.fn("SuperAgent.ready")(function* (move: Move, transfer: Transfer.Transfer) {
    const { snapshot } = transfer;
    if (snapshot.host.environmentId !== move.to || snapshot.host.epoch !== move.expectedEpoch)
      return yield* conflict();
    const config = yield* stage(transfer);
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* save({ move, phase: "ready" });
        const recent = {
          reset: true,
          ...(snapshot.pendingMerge ? { merge: snapshot.pendingMerge } : {}),
        };
        yield* sql`UPDATE vibeboss_super_agent_peer SET pending=${json(recent)} WHERE peer=${move.to}`;
        yield* agent.update((s) => ({ ...s, ...config }));
      }),
    );
  }, Effect.mapError(Profile.failed));
  const cancel = Effect.fn("SuperAgent.cancel")(function* (move: Move, detail: string) {
    if (!move.offline) yield* send({ action: "cancel", move, detail }).pipe(Effect.ignore);
    yield* failed(move, detail);
  });
  const claim = Effect.fn("SuperAgent.claim")(
    function* ({ expectedEpoch, takeover }: { expectedEpoch: number; takeover: boolean }) {
      const state = yield* agent.state;
      if (!state.host) return yield* conflict();
      if (state.host.environmentId === self && state.host.epoch === expectedEpoch + 1) return state;
      if (state.host.environmentId === self || state.host.epoch !== expectedEpoch)
        return yield* conflict();
      const to = state.host.environmentId;
      if (state.handover?.phase === "preparing") {
        const known = yield* read(to);
        if (known?.phase === "ready") {
          if (takeover) {
            const latest = yield* probe(to, true);
            if (latest.offline)
              return yield* finish({ ...known.move, offline: true, alone: latest.alone }, false);
          }
          return yield* finish(known.move, true);
        }
        if (known?.phase !== "asking") return yield* pending();
        yield* cancel(known.move, missing);
      }
      const { snapshot, offline, alone } = yield* probe(to, takeover);
      if (snapshot?.host.epoch !== expectedEpoch) return yield* conflict();
      const move = {
        offline,
        alone,
        from: self,
        to,
        moveId: id(),
        expectedEpoch,
        label: yield* host.local.label,
      };
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* save({ move, phase: "asking" });
          yield* agent.update((s) => ({ ...s, handover: { to: move.label, phase: "preparing" } }));
        }),
      );
      const result = yield* Effect.gen(function* () {
        if (offline) {
          if (!snapshot) return yield* conflict();
          return yield* ready(move, {
            snapshot,
            entries: [
              ...snapshot.recent,
              {
                ordinal: (snapshot.recent.at(-1)?.ordinal ?? 0) + 1,
                createdAt: yield* now,
                record: {
                  recordId: "host-moved:" + move.moveId,
                  threadId,
                  revision: 1,
                  body: { kind: "hostMoved", from: snapshot.host.label, to: move.label },
                },
              },
            ],
          });
        }
        const { decision, transfer } = yield* send({ action: "prepare", move });
        if (!transfer || decision.move.moveId !== move.moveId)
          return yield* Profile.error("unavailable", decision.detail ?? missing);
        yield* ready(move, transfer);
      }).pipe(Effect.result);
      if (result._tag === "Failure") {
        yield* cancel(move, result.failure.detail);
        return yield* result.failure;
      }
      return yield* finish(move, false);
    },
    serial,
    Effect.mapError(Profile.failed),
  );
  const recover = Effect.fn("SuperAgent.recover")(function* (peer: EnvironmentId) {
    const current = yield* read(peer);
    if (current?.phase === "ready") yield* finish(current.move, true);
    if (current?.phase === "asking") yield* cancel(current.move, missing);
    if (current?.phase === "failed" && current.cancelPending) {
      yield* send({ action: "cancel", move: current.move, detail: missing });
      yield* save({ ...current, cancelPending: false }).pipe(Effect.mapError(Profile.failed));
    }
  }, serial);
  // A restart before commit leaves the old machine authoritative.
  const interrupted = yield* sql<{
    peer: string;
  }>`SELECT peer FROM vibeboss_super_agent_peer WHERE json_extract(decision,'$.phase') IN ('offered','ready','asking')`;
  for (const row of interrupted) {
    const previous = yield* read(EnvironmentId.make(row.peer));
    if (previous?.phase === "offered" || previous?.phase === "asking")
      yield* failed(previous.move, missing, previous.phase === "asking" && !previous.move.offline);
    if (previous?.phase === "ready" && previous.move.offline) yield* finish(previous.move, true);
  }
  const collect = Effect.fn("SuperAgent.collect")(function* (
    peer: EnvironmentId,
    epoch: number,
    ack: boolean,
  ) {
    const previous = yield* store.retired(peer);
    if (!previous) return null;
    yield* idle;
    const snapshot = yield* store.localSnapshot;
    if (snapshot?.host.environmentId !== peer || snapshot.host.epoch !== epoch)
      return yield* conflict();
    if (!ack) return yield* Transfer.capture(host, { ...snapshot, host: previous });
    yield* append({
      snapshot,
      entries: [
        {
          ordinal: 1,
          createdAt: yield* now,
          record: {
            recordId: "host-moved:" + peer + ":" + epoch,
            threadId,
            revision: 1,
            body: { kind: "hostMoved", from: previous.label, to: snapshot.host.label },
          },
        },
      ],
    });
    yield* sql`UPDATE vibeboss_super_agent_peer SET pending=NULL WHERE peer=${peer} AND json_extract(pending,'$.retired.epoch')=${previous.epoch}`;
    return null;
  }, Effect.mapError(Profile.failed));
  const accept = Effect.fn("SuperAgent.mergeHistory")(function* (
    peer: EnvironmentId,
    epoch: number,
    transfer: Transfer.Transfer,
  ) {
    const current = yield* agent.state;
    if (
      current.host?.environmentId !== self ||
      current.host.epoch !== epoch ||
      current.handover?.phase === "preparing" ||
      transfer.snapshot.host.environmentId !== peer
    )
      return yield* conflict();
    yield* supplement(transfer);
  }, host.admission);
  return { receive, claim, recover, collect, accept };
}, Effect.orDie);
