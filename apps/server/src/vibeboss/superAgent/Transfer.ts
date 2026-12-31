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
import { folderOf } from "../ProjectMemory.ts";
import { atomic } from "../RulesVersions.ts";
import { id, json } from "../SyncStore.ts";
import { threadId } from "./Identity.ts";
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
  const sink = yield* EventSinkV2;
  const append = Effect.fn("SuperAgent.append")(function* (transfer: Transfer) {
    const events: OrchestrationV2DomainEvent[] = [];
    const ids = transfer.entries.flatMap((e) => ("id" in e ? [e.id] : []));
    const known = yield* host.projections.getMessagesById(threadId, ids);
    let next = yield* host.projections.getNextTurnItemOrdinal(threadId);
    for (const entry of transfer.entries) {
      if ("id" in entry) {
        if (known.has(entry.id)) continue;
        events.push(
          ...importedMessageEvents({
            prefix: "super-agent",
            index: next++ - 1,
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
          ordinal: old?.ordinal ?? next++,
          status: "completed",
          title: null,
          startedAt: at,
          completedAt: at,
          updatedAt: at,
          record,
        },
      });
    }
    if (events.length) yield* sink.write({ events });
  });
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
      yield* atomic(path.join(folder, "current.md"), snapshot.current);
      yield* atomic(path.join(folder, "decisions.md"), snapshot.decisions);
      yield* append(transfer);
      return {
        modelSelection: selection,
        drivers,
        firstOpenedAt: snapshot.firstOpenedAt,
        autoStart: snapshot.autoStart,
        robot: snapshot.robot,
        robotChosen: snapshot.robotChosen,
      };
    },
    Effect.provide(fs),
    Effect.mapError(Profile.failed),
  );
  return stage;
});
