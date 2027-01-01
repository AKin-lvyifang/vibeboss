import { EventId, IsoDateTime, PositiveInt, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import { TaskCardRecord } from "@t3tools/contracts/vibebossTaskCards";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { EventSinkV2 } from "../../orchestration-v2/EventSink.ts";
import { importedMessageEvents } from "../../orchestration-v2/importedHistory.ts";
import { folderOf, readOptional, hashOf } from "../ProjectMemory.ts";
import { atomic } from "../RulesVersions.ts";
import * as SqlClient from "effect/sql/SqlClient";
import { id, json, now } from "../SyncStore.ts";
import { threadId } from "./Identity.ts";
import { recoveredSetup } from "./Setup.ts";
import * as Profile from "./Profile.ts";
import * as Replica from "./Replica.ts";

const Entry = Schema.Union([
  Replica.Message,
  Schema.Struct({ record: TaskCardRecord, createdAt: IsoDateTime, ordinal: PositiveInt }),
]);
export const Transfer = Schema.Struct({ snapshot: Replica.Snapshot, entries: Schema.Array(Entry) });
export type Transfer = typeof Transfer.Type;
export const capture = Effect.fn("SuperAgent.capture")(function* (
  host: Replica.Local,
  snapshot: Replica.Snapshot,
) {
  const { recent, cleared } = yield* Replica.messages(host, 2000);
  const { turnItems } = yield* host.projections.getThreadRecords(threadId, ["turnItems"], {
    turnItemTypes: ["task_card"],
  });
  const entries: (typeof Entry.Type)[] = [...recent];
  for (const item of turnItems)
    if (item.type === "task_card" && (!cleared || item.ordinal >= (recent[0]?.ordinal ?? 0))) {
      entries.push({
        ordinal: item.ordinal,
        createdAt: DateTime.formatIso(item.startedAt ?? item.updatedAt),
        record: item.record,
      });
    }
  entries.sort((a, b) => a.ordinal - b.ordinal);
  let bytes = 0;
  let start = entries.length;
  while (start > 0 && (bytes += Buffer.byteLength(json(entries[start - 1])) + 1) < 4 * 1024 * 1024)
    start--;
  return { snapshot: { ...snapshot, cleared }, entries: entries.slice(start) };
});
export const make = Effect.fn("SuperAgent.stage")(function* (host: Replica.Local) {
  const fs = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const path = yield* Path.Path;
  const folder = yield* folderOf(host.root);
  const sql = yield* SqlClient.SqlClient;
  const sink = yield* EventSinkV2;
  const append = Effect.fn("SuperAgent.append")(function* (transfer: Transfer) {
    const events: OrchestrationV2DomainEvent[] = [];
    const ids = transfer.entries.flatMap((e) => ("id" in e ? [e.id] : []));
    const known = yield* host.projections.getMessagesById(threadId, ids);
    // Only re-number this thread's displaced suffix, using normal projection events.
    const { turnItems } = yield* host.projections.getThreadRecords(threadId, ["turnItems"]);
    let cursor = 0,
      next = 1;
    const insert = (at: number) => {
      while (cursor < turnItems.length) {
        const item = turnItems[cursor]!;
        if ((item.startedAt ?? item.updatedAt).epochMilliseconds > at) break;
        cursor++;
        next = Math.max(next, item.ordinal);
        if (next !== item.ordinal)
          events.push({
            type: "turn-item.updated",
            threadId,
            id: EventId.make(id()),
            occurredAt: item.updatedAt,
            payload: { ...item, ordinal: next },
          });
        next++;
      }
      return next++;
    };
    for (const entry of transfer.entries.toSorted(
      (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt),
    )) {
      if ("id" in entry) {
        if (known.has(entry.id)) continue;
        events.push(
          ...importedMessageEvents({
            prefix: "super-agent:" + hashOf(entry.id),
            index: insert(Date.parse(entry.createdAt)) - 1,
            threadId,
            messageId: entry.id,
            message: entry,
            freshContext: transfer.snapshot.cleared === entry.id,
          }),
        );
        continue;
      }
      const { record } = entry;
      if (record.threadId !== threadId)
        return yield* Profile.error("conflict", "任务卡所属会话不匹配。");
      const itemId = TurnItemId.make(record.recordId);
      const old = yield* host.projections.getTurnItem({ threadId, itemId });
      if (old && (old.type !== "task_card" || old.record.revision >= record.revision)) continue;
      const at = DateTime.makeUnsafe(entry.createdAt);
      events.push({
        type: "turn-item.updated",
        threadId,
        id: EventId.make(id()),
        occurredAt: at,
        payload: {
          type: "task_card",
          id: itemId,
          threadId,
          runId: null,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: old?.ordinal ?? insert(at.epochMilliseconds),
          status: "completed",
          title: null,
          startedAt: at,
          completedAt: at,
          updatedAt: at,
          record,
        },
      });
    }
    if (events.length) {
      insert(Infinity);
      // EventSink normalizes positions before storing events. Reserve the exact
      // slots in the same transaction so earlier imports can precede local turns.
      const positions = events.flatMap((e) =>
        e.type === "turn-item.updated" ? [{ id: e.payload.id, ordinal: e.payload.ordinal }] : [],
      );
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`DELETE FROM orchestration_v2_turn_item_positions WHERE thread_id=${threadId} AND turn_item_id IN (SELECT json_extract(value,'$.id') FROM json_each(${json(positions)}))`;
          yield* sql`INSERT INTO orchestration_v2_turn_item_positions(thread_id,turn_item_id,ordinal)
          SELECT ${threadId},json_extract(value,'$.id'),json_extract(value,'$.ordinal') FROM json_each(${json(positions)})`;
          yield* sink.write({ events });
        }),
      );
    }
  });
  const memory = Effect.fn("SuperAgent.preserve")(function* (
    snapshot: Replica.Snapshot,
    replace: boolean,
  ) {
    const changes: string[] = [];
    const label = replace ? yield* host.local.label : snapshot.host.label;
    const suffix =
      label.replaceAll(/[^a-zA-Z0-9一-龥_-]/gu, "_").slice(0, 60) +
      "-" +
      (yield* now).replaceAll(":", "-");
    for (const key of ["current", "decisions"] as const) {
      const name = key + ".md";
      const before = (yield* readOptional(folder, name)) ?? "";
      const incoming = snapshot[key];
      if (before === incoming) continue;
      const backup = replace ? before : incoming;
      if (backup) yield* atomic(path.join(folder, key + "-" + suffix + ".md"), backup);
      if (replace) yield* atomic(path.join(folder, name), incoming);
      else if (incoming)
        changes.push(name + " 本机内容\n" + before + "\n" + label + " 的内容\n" + incoming);
    }
    if (snapshot.log) yield* host.profile.mergeLog(snapshot.log);
    return changes.length
      ? ["两台电脑的记忆有差异。请核对以下内容，将需要保留的部分合并后写回。", ...changes].join(
          "\n",
        )
      : "";
  });
  const supplement = Effect.fn("SuperAgent.supplement")(
    function* (transfer: Transfer) {
      const { snapshot } = transfer;
      const [old] = yield* sql<{
        merge: string | null;
      }>`SELECT json_extract(pending,'$.merge') AS merge FROM vibeboss_super_agent_peer WHERE peer=${snapshot.host.environmentId}`;
      const merge = [
        ...new Set(
          [old?.merge, snapshot.pendingMerge, yield* memory(snapshot, false)].filter(Boolean),
        ),
      ].join("\n");
      yield* append(transfer);
      if (merge || transfer.entries.length)
        yield* sql`UPDATE vibeboss_super_agent_peer SET pending=${json({ reset: true, merge })} WHERE peer=${snapshot.host.environmentId}`;
    },
    Effect.provide(fs),
    Effect.mapError(Profile.failed),
  );
  const stage = Effect.fn("SuperAgent.prepareHost")(
    function* (transfer: Transfer) {
      const { snapshot } = transfer;
      const { drivers, modelSelection: preferred } = yield* host.local.choices;
      const model = snapshot.modelSelection;
      const selection =
        model && drivers.some((d) => d.available && d.providerInstanceId === model.instanceId)
          ? model
          : preferred;
      if (!selection) return yield* Profile.error("unavailable", "请先添加可用的智能体。");
      yield* host.local.ensure(selection);
      yield* memory(snapshot, true);
      yield* append(transfer);
      return {
        modelSelection: model ?? selection,
        drivers,
        firstOpenedAt: snapshot.firstOpenedAt,
        setup: recoveredSetup(snapshot.setup),
        autoStart: snapshot.autoStart,
        robot: snapshot.robot,
        robotChosen: snapshot.robotChosen,
      };
    },
    Effect.provide(fs),
    Effect.mapError(Profile.failed),
  );
  return { stage, supplement, append };
});
