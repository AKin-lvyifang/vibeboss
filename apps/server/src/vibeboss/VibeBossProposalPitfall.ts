import type { TasteEntry, TasteFields, TasteUpdate, TasteRemove } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as DateTime from "effect/DateTime";
import * as SqlClient from "effect/sql/SqlClient";
import * as Config from "../config.ts";
import { ProposalWriteIncomplete } from "./VibeBossProposalRecoveryError.ts";
import * as Settings from "../serverSettings.ts";
import * as Store from "./TasteStore.ts";
import * as Versions from "./RulesVersions.ts";
import * as Recall from "./TasteRecall.ts";
import type { Origin, WriteIntent } from "./VibeBossProposalTargets.ts";

export type Change =
  | {
      kind: "add";
      fields: typeof TasteFields.Type;
      source?: TasteEntry["sources"][number];
      scriptable?: string | null;
    }
  | ({ kind: "update" } & typeof TasteUpdate.Type)
  | ({ kind: "remove" } & typeof TasteRemove.Type);
type Raw = { id: string; body: string; scene_checked: number };
export interface Patch {
  before: Raw[];
  after: Raw[];
  entryId: string;
}
const json = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const getRaw = (db: SqlClient.SqlClient, id: string) =>
  db<Raw>`SELECT id,body,scene_checked FROM vibeboss_taste_entries WHERE id=${id}`;
const format = (entry: Store.Fields | TasteEntry) =>
  [
    entry.title,
    "别做成：" + entry.avoid,
    "要做成：" + entry.want,
    "适用时机：" + entry.recallWhen,
    ...(entry.exception ? ["例外：" + entry.exception] : []),
  ].join("\n");
export const prepareChange = Effect.fn("MemoryProposal.preparePitfallChange")(function* (
  origin: Pick<Origin, "title" | "threadId">,
  change: Change,
) {
  const db = yield* SqlClient.SqlClient;
  const before: Raw[] = [],
    after: Raw[] = [];
  let entry: TasteEntry,
    previous: TasteEntry | null = null;
  if (change.kind === "add") {
    entry = yield* Store.newEntry(change.fields, change.source, change.scriptable);
    const all = yield* Store.entries(db);
    if (all.length >= 200) {
      const oldest = Store.evictionCandidate(all);
      if (!oldest) return yield* Versions.error("避坑记忆已满，请先删除一条。");
      before.push(...(yield* getRaw(db, oldest.id)));
    }
  } else {
    before.push(...(yield* getRaw(db, change.id)));
    previous = before[0] ? yield* Store.decodeRow(before[0]) : null;
    if (!previous || previous.version !== change.expectedVersion)
      return yield* Versions.error("这条避坑记忆已经改变。");
    entry =
      change.kind === "remove"
        ? previous
        : {
            ...previous,
            ...change.fields,
            version: previous.version + 1,
            editedByUser: true,
            updatedAt: DateTime.formatIso(yield* DateTime.now),
          };
  }
  const savedAt =
    change.kind === "remove" ? DateTime.formatIso(yield* DateTime.now) : entry.updatedAt;
  if (change.kind !== "remove") {
    const originThread = entry.originThread ?? {
      threadId: origin.threadId,
      title: origin.title,
      at: savedAt,
    };
    after.push({ id: entry.id, body: json({ ...entry, originThread }), scene_checked: 1 });
  }
  return {
    savedAt,
    before: previous ? format(previous) : "",
    after: change.kind === "remove" ? "" : format(entry),
    patch: { before, after, entryId: entry.id },
    category: entry.scene,
  };
});
export const plan = Effect.fn("MemoryProposal.pitfallPlan")(function* (
  origin: Origin,
  change: Change,
) {
  if (!(yield* (yield* Settings.ServerSettingsService).getSettings).tasteMemoryEnabled)
    return yield* Versions.error("请先启用避坑记忆。");
  return yield* prepareChange(origin, change);
});
const snapshot = (row: Raw) =>
  Store.readLegacy(row.body).pipe(Effect.map((entry) => ({ row, entry })));
type Snapshot = Effect.Success<ReturnType<typeof snapshot>>;
function matches(current: Snapshot[], expected: Snapshot[], restoring: boolean) {
  return (
    current.length === expected.length &&
    expected.every(({ row, entry }) => {
      const found = current.find((c) => c.row.id === row.id);
      if (!found || found.row.scene_checked !== row.scene_checked) return false;
      const live = found.entry;
      if (!restoring && live.version !== entry.version) return false;
      // A prior undo can restore this exact revision under a newer public version.
      // User edits always discard undoVersion, even if the user retypes the same text.
      return (
        (live.undoVersion ?? live.version) === (entry.undoVersion ?? entry.version) &&
        live.scene === entry.scene &&
        live.title === entry.title &&
        live.avoid === entry.avoid &&
        live.want === entry.want &&
        live.recallWhen === entry.recallWhen &&
        (live.exception ?? "") === (entry.exception ?? "") &&
        live.scriptable === entry.scriptable &&
        live.editedByUser === entry.editedByUser
      );
    })
  );
}
export const commit = Effect.fn("MemoryProposal.commitPitfall")(function* (
  patch: Patch,
  intent?: WriteIntent,
) {
  const db = yield* SqlClient.SqlClient;
  const reverse = intent?.action === "undo";
  const restoring = reverse || intent?.action === "redo";
  const from = reverse ? patch.after : patch.before,
    to = reverse ? patch.before : patch.after;
  const ids = [...new Set([...from, ...to].map((row) => row.id))].sort();
  yield* db.withTransaction(
    Effect.gen(function* () {
      const current = (yield* Effect.forEach(ids, (id) => getRaw(db, id))).flat();
      const live = yield* Effect.forEach(current, snapshot);
      const target = yield* Effect.forEach(to, snapshot);
      if (intent?.resume && matches(live, target, restoring)) return;
      if (!matches(live, yield* Effect.forEach(from, snapshot), restoring))
        return yield* Versions.error("避坑条目已有后续更改。");
      const counts = yield* db<{ n: number }>`SELECT count(*) n FROM vibeboss_taste_entries`;
      if ((counts[0]?.n ?? 0) - current.length + to.length > 200)
        return yield* Versions.error("恢复后将超过 200 条。");
      const at = DateTime.formatIso(yield* DateTime.now);
      const restored = target.map(({ row, entry }) => {
        // An evicted legacy row must be restored byte-for-byte, including its unchecked scene.
        if (row.id !== patch.entryId) return row;
        const latest = live.find((c) => c.row.id === row.id)?.entry;
        if (!latest && !restoring) return row;
        const body = json({
          ...entry,
          ...(latest && {
            weeklyHits: latest.weeklyHits,
            sources: latest.sources,
            status: latest.status,
            selectionProblem: latest.selectionProblem,
          }),
          ...(restoring && {
            undoVersion: entry.undoVersion ?? entry.version,
            version: Math.max(entry.version, latest?.version ?? 0) + 1,
            updatedAt: at,
          }),
        });
        return { ...row, body };
      });
      // Save the live snapshot before removing a row so redo retains later observations.
      patch.before = reverse ? restored : current;
      patch.after = reverse ? current : restored;
      for (const id of ids) yield* db`DELETE FROM vibeboss_taste_entries WHERE id=${id}`;
      for (const row of restored)
        yield* db`INSERT INTO vibeboss_taste_entries(id,body,scene_checked) VALUES(${row.id},${row.body},${row.scene_checked})`;
      // Persist the refreshed snapshots atomically with the changed rows for crash recovery.
      if (intent) yield* intent.saveIntent;
    }),
  );
});
export const apply = Effect.fn("MemoryProposal.pitfallApply")(function* (
  patch: Patch,
  intent: WriteIntent,
) {
  if (
    intent.action !== "undo" &&
    !(yield* (yield* Settings.ServerSettingsService).getSettings).tasteMemoryEnabled
  )
    return yield* Versions.error("请先启用避坑记忆。");
  yield* commit(patch, intent);
  yield* Recall.refresh((yield* Config.ServerConfig).stateDir).pipe(
    Effect.mapError((cause) => new ProposalWriteIncomplete({ cause })),
  );
});
