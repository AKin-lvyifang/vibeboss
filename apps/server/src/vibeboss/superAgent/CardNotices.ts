import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { TaskCardSummary } from "@t3tools/contracts/vibebossTaskCards";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as Struct from "effect/Struct";
import type { Actions } from "../taskCards/TaskCardActions.ts";
import * as Model from "../taskCards/TaskCardModel.ts";
import { json, now } from "../SyncStore.ts";
import { threadId } from "./Identity.ts";
import type { Local } from "./Replica.ts";

const labels = {
  confirm: "等用户确认",
  check: "等用户验收",
  approve: "等用户批准",
  error: "有异常",
  conflict: "有冲突",
  done: "已完成",
};
const Ack = Schema.Struct(Struct.pick(TaskCardSummary.fields, ["id", "revision"]));
export const Acks = Schema.Array(Ack);
export const Notices = Schema.Array(
  Schema.Struct({
    ...Ack.fields,
    number: TaskCardSummary.fields.number,
    title: TaskCardSummary.fields.title,
    status: Schema.Literals(["confirm", "check", "approve", "error", "conflict", "done"]),
  }),
);
type Notice = (typeof Notices.Type)[number];
const key = (owner: EnvironmentId, id: string) => "peerNotice:" + json([owner, id]);

export const make = Effect.fn("SuperAgent.cardNotices")(function* (
  host: Local,
  executor?: Actions,
) {
  const self = host.local.environmentId;
  const sql = yield* SqlClient.SqlClient;
  const serial = (yield* Semaphore.make(1)).withPermits(1);
  const receipts = (owner: EnvironmentId) => sql<{
    id: string;
    revision: number;
  }>`SELECT json_extract(body,'$.id') AS id,json_extract(body,'$.revision') AS revision
    FROM vibeboss_task_card_log WHERE kind='peerNotice' AND json_extract(body,'$.owner')=${owner}`;
  const remember = Effect.fn("SuperAgent.rememberNotice")(function* (
    owner: EnvironmentId,
    items: typeof Acks.Type,
  ) {
    if (!items.length) return;
    const at = yield* now;
    const rows = items.map(({ id, revision }) => ({ id, revision, owner, key: key(owner, id) }));
    yield* sql`INSERT INTO vibeboss_task_card_log(kind,at,request_id,state,body)
      SELECT 'peerNotice',${at},json_extract(value,'$.key'),'done',value FROM json_each(${json(rows)}) WHERE true
      ON CONFLICT(request_id) DO UPDATE SET at=excluded.at,body=excluded.body
      WHERE json_extract(excluded.body,'$.revision')>json_extract(body,'$.revision')`;
  });
  const pending = Effect.gen(function* () {
    const seen = new Map((yield* receipts(self)).map((r) => [r.id, r.revision]));
    const result: Notice[] = [];
    for (const c of yield* host.store.list(undefined, true)) {
      if (!c.followed || (seen.get(c.id) ?? 0) >= c.revision) continue;
      const { id, revision, status, number, title } = Model.toCard(c);
      if (Object.hasOwn(labels, status))
        result.push({ id, revision, status: status as keyof typeof labels, number, title });
    }
    return result;
  });
  const deliver = Effect.fn("SuperAgent.deliverNotice")(function* (
    peer:
      | undefined
      | {
          from: EnvironmentId;
          label: string;
          notices?: typeof Notices.Type;
        },
  ) {
    if (!executor) return;
    const current = yield* host.agent.state;
    if (
      current.host?.environmentId !== self ||
      current.threadId !== threadId ||
      current.handover?.phase === "preparing"
    )
      return;
    const send = Effect.fnUntraced(function* (
      owner: EnvironmentId,
      label: string,
      items: typeof Notices.Type,
    ) {
      const seen = new Map((yield* receipts(owner)).map((r) => [r.id, r.revision]));
      for (const row of items) {
        if ((seen.get(row.id) ?? 0) >= row.revision) continue;
        yield* executor.notice(owner === self ? row.id : "", {
          id: key(owner, row.id) + ":" + row.revision,
          threadId,
          text:
            "任务有变化：" + label + " #" + row.number + " " + row.title + " " + labels[row.status],
        });
        yield* remember(owner, [row]);
        if (owner !== self) yield* host.store.notify({ ids: [] });
      }
    });
    if (peer?.notices) yield* send(peer.from, peer.label, peer.notices);
    yield* send(self, yield* host.local.label, yield* pending);
  }, serial);
  return { pending, receipts, remember, deliver };
});
