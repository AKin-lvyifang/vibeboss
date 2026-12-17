// oxlint-disable effecttsgo/node-builtin-import -- assign stable UUIDs to new entries.
import * as DateTime from "effect/DateTime";
import * as NodeCrypto from "node:crypto";
import { TasteEntry, type TasteScene, isTasteScene, type TasteFields } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

type Db = SqlClient.SqlClient;
export type Fields = typeof TasteFields.Type;
const storedEntry = Schema.Struct({
  ...TasteEntry.fields,
  scene: Schema.optionalKey(Schema.Unknown),
  undoVersion: Schema.optionalKey(Schema.Number),
  retired: Schema.optionalKey(
    Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String })),
  ),
  supersessionId: Schema.optionalKey(Schema.String),
});
export const readLegacy = Schema.decodeUnknownEffect(Schema.fromJsonString(storedEntry));
type EntryRow = { body: string; scene_checked: number };
export const decodeRow = (row: EntryRow) =>
  readLegacy(row.body).pipe(
    Effect.map(
      ({
        undoVersion: _undoVersion,
        retired: _retired,
        supersessionId: _supersessionId,
        ...entry
      }): TasteEntry => ({
        ...entry,
        scene: row.scene_checked && isTasteScene(entry.scene) ? entry.scene : null,
      }),
    ),
  );
export const isClassified = (entry: TasteEntry): entry is TasteEntry & { scene: TasteScene } =>
  entry.scene !== null;
export const isActive = (entry: TasteEntry): entry is TasteEntry & { scene: TasteScene } =>
  isClassified(entry) && !entry.supersededBy;
export const entries = Effect.fn("TasteStore.entries")(function* (db: Db) {
  const rows =
    yield* db<EntryRow>`SELECT body,scene_checked FROM vibeboss_taste_entries ORDER BY rowid DESC`;
  return yield* Effect.forEach(rows, decodeRow);
});
export const get = Effect.fn("TasteStore.get")(function* (db: Db, id: string) {
  const rows =
    yield* db<EntryRow>`SELECT body,scene_checked FROM vibeboss_taste_entries WHERE id=${id}`;
  return rows[0] ? yield* decodeRow(rows[0]) : null;
});
// Observations must not overwrite the original scene, private questions or undo metadata.
export const save = (db: Db, entry: TasteEntry) =>
  db`UPDATE vibeboss_taste_entries SET body=json_set(body,
    '$.weeklyHits',json(${encodeJson(entry.weeklyHits)}), '$.sources',json(${encodeJson(entry.sources)}),
    '$.updatedAt',${entry.updatedAt}, '$.status',${entry.status},
    '$.selectionProblem',json(${encodeJson(entry.selectionProblem)}))
    WHERE id=${entry.id} AND json_extract(body,'$.version')=${entry.version}`;
export const newEntry = Effect.fn("TasteStore.newEntry")(function* (
  fields: Fields,
  source?: TasteEntry["sources"][number],
  scriptable: string | null = null,
) {
  const at = DateTime.formatIso(yield* DateTime.now);
  const entry: TasteEntry = {
    ...fields,
    id: NodeCrypto.randomUUID(),
    version: 1,
    createdAt: at,
    updatedAt: at,
    status: "watch",
    scriptable,
    revisions: 0,
    selectionProblem: false,
    author: source ? "model" : "user",
    editedByUser: !source,
    sources: source ? [source] : [],
    weeklyHits: [],
  };
  return entry;
});

export function weekOf(date: string) {
  return DateTime.formatIsoDateUtc(
    DateTime.startOf(DateTime.add(DateTime.makeUnsafe(date), { hours: 8 }), "week", {
      weekStartsOn: 1,
    }),
  );
}
export function counted(
  entry: TasteEntry,
  week: string,
  counts: { tasks?: number; injections?: number; corrections?: number },
): TasteEntry {
  const prev = entry.weeklyHits.find((w) => w.week === week) ?? {
    week,
    tasks: 0,
    injections: 0,
    corrections: 0,
  };
  return {
    ...entry,
    weeklyHits: [
      ...entry.weeklyHits.filter((w) => w.week !== week),
      {
        week,
        tasks: prev.tasks + (counts.tasks ?? 0),
        injections: prev.injections + (counts.injections ?? 0),
        corrections: prev.corrections + (counts.corrections ?? 0),
      },
    ]
      .sort((a, b) => a.week.localeCompare(b.week))
      .slice(-27),
  };
}

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
