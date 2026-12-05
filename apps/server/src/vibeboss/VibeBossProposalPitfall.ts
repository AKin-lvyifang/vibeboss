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
import type { Origin } from "./VibeBossProposalTargets.ts";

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
    previous = yield* Store.get(db, change.id);
    if (!previous || previous.version !== change.expectedVersion)
      return yield* Versions.error("这条避坑记忆已经改变。");
    before.push(...(yield* getRaw(db, change.id)));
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
export const commit = Effect.fn("MemoryProposal.commitPitfall")(function* (
  patch: Patch,
  reverse: boolean,
  resume: boolean,
) {
  const db = yield* SqlClient.SqlClient;
  const from = reverse ? patch.after : patch.before,
    to = reverse ? patch.before : patch.after;
  const ids = [...new Set([...from, ...to].map((row) => row.id))].sort();
  const matches = (a: readonly Raw[], b: readonly Raw[]) =>
    a.length === b.length &&
    a.every((row) =>
      b.some(
        (other) =>
          other.id === row.id &&
          other.body === row.body &&
          other.scene_checked === row.scene_checked,
      ),
    );
  yield* db.withTransaction(
    Effect.gen(function* () {
      const current = (yield* Effect.forEach(ids, (id) => getRaw(db, id))).flat();
      if (resume && matches(current, to)) return;
      if (!matches(current, from)) return yield* Versions.error("避坑条目已有后续更改。");
      const counts = yield* db<{ n: number }>`SELECT count(*) n FROM vibeboss_taste_entries`;
      if ((counts[0]?.n ?? 0) - current.length + to.length > 200)
        return yield* Versions.error("恢复后将超过 200 条。");
      for (const id of ids) yield* db`DELETE FROM vibeboss_taste_entries WHERE id=${id}`;
      for (const row of to)
        yield* db`INSERT INTO vibeboss_taste_entries(id,body,scene_checked) VALUES(${row.id},${row.body},${row.scene_checked})`;
    }),
  );
});
export const apply = Effect.fn("MemoryProposal.pitfallApply")(function* (
  patch: Patch,
  reverse: boolean,
  resume: boolean,
) {
  if (!reverse && !(yield* (yield* Settings.ServerSettingsService).getSettings).tasteMemoryEnabled)
    return yield* Versions.error("请先启用避坑记忆。");
  yield* commit(patch, reverse, resume);
  yield* Recall.refresh((yield* Config.ServerConfig).stateDir).pipe(
    Effect.mapError((cause) => new ProposalWriteIncomplete({ cause })),
  );
});
