import { VibeBossError } from "@t3tools/contracts/vibeboss";
import type {
  TasteEntry,
  TasteFields,
  TasteRemove,
  TasteUpdate,
} from "@t3tools/contracts/vibebossTaste";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Store from "./TasteEntries.ts";
import * as Links from "./TasteLinks.ts";
import { judgmentFor } from "./TasteQuestions.ts";
import type { Origin, WriteIntent } from "./VibeBossProposalTargets.ts";

type Source = TasteEntry["sources"][number];
type Generated = { generalUi?: boolean; question?: string; related?: readonly Links.Suggested[] };
type Existing = typeof TasteRemove.Type;
type Addition = Generated & { fields: typeof TasteFields.Type; scriptable?: string | null };
export type Change =
  | ({ kind: "add"; source?: Source; preserveId?: string } & Addition)
  | ({ kind: "duplicate"; source: Source } & Existing)
  | ({ kind: "merge"; source: Source; exception?: string; condition?: string } & Existing &
      Generated)
  | ({ kind: "supersede"; source: Source } & Existing & Addition)
  | ({ kind: "update" } & typeof TasteUpdate.Type)
  | ({ kind: "remove" } & Existing);
export const displayKind = (kind: Change["kind"]) =>
  (
    {
      add: "add",
      duplicate: "append",
      merge: "edit",
      supersede: "replace",
      update: "edit",
      remove: "remove",
    } as const
  )[kind];

type Raw = { id: string; body: string; scene_checked: number };
export interface Patch {
  before: Raw[];
  after: Raw[];
  entryId: string;
  kind?: Change["kind"];
  source?: Source;
  displaced?: Source;
  links?: { before: Links.Link[]; after: Links.Link[]; peers: Record<string, number> };
  committedRequest?: string;
}
const error = (detail: string) => new VibeBossError({ detail });
const json = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const getRaw = (db: SqlClient.SqlClient, id: string) =>
  db<Raw>`SELECT id,body,scene_checked FROM vibeboss_taste_entries WHERE id=${id}`;
const format = (entry: TasteEntry) =>
  [
    entry.title,
    "别做成：" + entry.avoid,
    "要做成：" + entry.want,
    "适用时机：" + entry.recallWhen,
    ...(entry.exception ? ["例外：" + entry.exception] : []),
  ].join("\n");
export const sameSource = (a: Source, b: Source) =>
  a.threadId === b.threadId && a.at === b.at && a.quote === b.quote;
function withSource(sources: readonly Source[], source: Source) {
  return [...sources.filter((s) => !sameSource(s, source)), source]
    .sort((a, b) => a.at.localeCompare(b.at))
    .slice(-5);
}
const append = (old: string | undefined, next: string | undefined) =>
  next && !old?.includes(next) ? [old, next].filter(Boolean).join("；") : old;
const raw = (entry: TasteEntry, privateData: object = {}): Raw => ({
  id: entry.id,
  body: json({ ...entry, ...privateData }),
  scene_checked: 1,
});

export const prepareChange = Effect.fn("TasteChanges.prepare")(function* (
  origin: Pick<Origin, "title" | "threadId"> | undefined,
  change: Change,
  operationId?: string,
) {
  const db = yield* SqlClient.SqlClient;
  const before: Raw[] = [],
    after: Raw[] = [];
  const savedAt = DateTime.formatIso(yield* DateTime.now);
  const related = "related" in change ? change.related : undefined;
  const question = "question" in change ? change.question : undefined;
  const previousRow = change.kind === "add" ? undefined : (yield* getRaw(db, change.id))[0];
  const previous = previousRow ? yield* Store.decodeRow(previousRow) : null;
  const privateData = previousRow ? yield* Store.readLegacy(previousRow.body) : null;
  if (previousRow) before.push(previousRow);
  let entry: TasteEntry;
  if (
    change.kind !== "add" &&
    (!previous || previous.supersededBy || previous.version !== change.expectedVersion)
  )
    return yield* error("这条避坑记忆已经改变，请刷新。");
  if (change.kind === "add" || change.kind === "supersede") {
    entry = yield* Store.newEntry(change.fields, change.source, change.scriptable);
    if (previous) {
      if (!operationId || previous.scene !== entry.scene) return yield* error("缺少取代依据。");
      after.push(
        raw(
          {
            ...previous,
            supersededBy: entry.id,
            version: previous.version + 1,
            updatedAt: savedAt,
          },
          { supersessionId: operationId, retired: privateData?.retired },
        ),
      );
    } else {
      const all = yield* Store.entries(db);
      const active = all.filter((e) => !e.supersededBy);
      if (active.length >= 200) {
        const protect = new Set([
          ...all.map((e) => e.supersededBy),
          ...(change.kind === "add" && change.preserveId ? [change.preserveId] : []),
          ...(related ?? []).map((r) => r.id),
        ]);
        const oldest = active
          .filter((e) => !e.editedByUser && !protect.has(e.id))
          .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))[0];
        if (!oldest) return yield* error("避坑记忆已满，请先删除一条。");
        before.push(...(yield* getRaw(db, oldest.id)));
      }
    }
  } else {
    if (!previous) return yield* error("找不到这条避坑记忆。");
    entry = previous;
    if (change.kind === "update") {
      entry = {
        ...previous,
        ...change.fields,
        version: previous.version + 1,
        editedByUser: true,
        updatedAt: savedAt,
      };
    } else if (change.kind === "merge") {
      const exception = append(previous.exception, change.exception);
      const recallWhen = append(previous.recallWhen, change.condition)!;
      if (
        previous.editedByUser ||
        (exception === previous.exception && recallWhen === previous.recallWhen) ||
        (exception?.length ?? 0) > 400 ||
        recallWhen.length > 240
      )
        return yield* error("无法安全补充这条避坑记忆。");
      entry = {
        ...previous,
        recallWhen,
        ...(exception ? { exception } : {}),
        updatedAt: savedAt,
        version: previous.version + 1,
        sources: withSource(previous.sources, change.source),
      };
    } else if (change.kind === "duplicate") {
      entry = { ...previous, sources: withSource(previous.sources, change.source) };
    }
  }
  if (change.kind !== "remove") {
    if (origin && !entry.originThread && change.kind !== "duplicate") {
      entry = {
        ...entry,
        originThread: { threadId: origin.threadId, title: origin.title, at: savedAt },
      };
    }
    const retired =
      change.kind === "supersede" && previous
        ? [...(privateData?.retired ?? []), { id: previous.id, title: previous.title }]
        : privateData?.retired;
    if (change.kind === "merge") {
      entry = Store.counted(entry, Store.weekOf(change.source.at), { corrections: 1 });
    }
    after.push(
      raw(entry, {
        retired,
        ...(question
          ? {
              judgment: judgmentFor(
                entry.version,
                question,
                "generalUi" in change ? change.generalUi : undefined,
              ),
            }
          : {}),
        ...(related ? { linksChecked: { rule: Links.LINK_RULE, version: entry.version } } : {}),
      }),
    );
  }
  const patch: Patch = { before, after, entryId: entry.id, kind: change.kind };
  if ((change.kind === "duplicate" || change.kind === "merge") && previous) {
    patch.source = change.source;
    const displaced = previous.sources.find((s) => !entry.sources.some((t) => sameSource(s, t)));
    if (displaced) patch.displaced = displaced;
  }
  if (change.kind !== "duplicate") {
    const oldLinks: Links.Link[] = [],
      newLinks: Links.Link[] = [];
    for (const row of before) {
      if (change.kind === "supersede") continue; // Dormant until restored. Never transfer links to the new id.
      const removed = !after.some((r) => r.id === row.id);
      oldLinks.push(
        ...(yield* Links.connected(db, row.id)).filter((l) => removed || l.origin === "automatic"),
      );
    }
    const currentLinks = related?.length ? yield* Links.connected(db, entry.id) : [];
    for (const r of related ?? []) {
      const peer = yield* Store.get(db, r.id);
      if (
        !operationId ||
        !peer ||
        !Store.isActive(peer) ||
        r.id === entry.id ||
        r.id === previous?.id
      )
        continue;
      const existing = currentLinks.find((l) => Links.other(l, entry.id) === r.id);
      if (existing && existing.origin !== "automatic") continue;
      newLinks.push(Links.automatic(entry.id, r, operationId));
    }
    const peers: Record<string, number> = {};
    for (const link of [...oldLinks, ...newLinks]) {
      for (const id of [link.left_id, link.right_id]) {
        if (![...before, ...after].some((r) => r.id === id)) {
          const peer = yield* Store.get(db, id);
          if (peer) peers[id] = peer.version;
        }
      }
    }
    patch.links = { before: oldLinks, after: newLinks, peers };
  }
  // The caller stores only the patch and summaries in a proposal, never the public row twice.
  return {
    entry,
    savedAt,
    before: previous ? format(previous) : "",
    after: change.kind === "remove" ? "" : format(entry),
    patch,
    category: entry.scene,
  };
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
      // Undoing a subsequent change restores the prior content identity under a newer version.
      // User edits always discard undoVersion, even when retyping the same text.
      return (
        (live.undoVersion ?? live.version) === (entry.undoVersion ?? entry.version) &&
        live.supersededBy === entry.supersededBy &&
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
const key = (row: Links.Link) => json([row.left_id, row.right_id]);
const applyLinks = Effect.fn("TasteChanges.applyLinks")(function* (
  db: SqlClient.SqlClient,
  patch: Patch,
  reverse: boolean,
  from: Raw[],
  to: Raw[],
) {
  if (patch.kind === "duplicate") return;
  const links = patch.links;
  const before = links ? (reverse ? links.after : links.before) : [];
  const after = links ? (reverse ? links.before : links.after) : [];
  const touched = new Set([...before, ...after].map(key));
  const affected = new Set([...from, ...to].map((row) => row.id));
  const conflict = error("关联已改变，请刷新后核对。");
  for (const [id, version] of Object.entries(links?.peers ?? {})) {
    const peer = yield* Store.get(db, id);
    if (!peer || peer.version !== version) return yield* conflict;
  }
  for (const id of affected) {
    if (patch.kind === "supersede" && id !== patch.entryId) continue;
    const removing = !to.some((row) => row.id === id);
    const current = yield* Links.connected(db, id);
    for (const row of current) {
      if (touched.has(key(row))) {
        if (!before.some((b) => key(b) === key(row) && b.operation_id === row.operation_id))
          return yield* conflict;
      } else if (row.origin !== "automatic") {
        if (removing) return yield* conflict;
        continue;
      }
      yield* Links.remove(db, row);
    }
    if (
      before.some(
        (b) => (b.left_id === id || b.right_id === id) && !current.some((c) => key(c) === key(b)),
      )
    )
      return yield* conflict;
  }
  for (const row of after) yield* Links.put(db, row);
});
function observed(
  entry: Snapshot["entry"],
  latest: Snapshot["entry"],
  patch: Patch,
  reverse: boolean,
) {
  let sources = latest.sources;
  let weeklyHits = latest.weeklyHits;
  if (patch.source) {
    const source = patch.source;
    if (reverse) {
      sources = sources.filter((s) => !sameSource(s, source));
      if (patch.displaced) sources = withSource(sources, patch.displaced);
    } else sources = withSource(sources, source);
    if (patch.kind === "merge") {
      const week = Store.weekOf(source.at);
      if (!reverse || weeklyHits.some((w) => w.week === week && w.corrections > 0))
        weeklyHits = Store.counted({ ...latest, scene: null }, week, {
          corrections: reverse ? -1 : 1,
        }).weeklyHits;
    }
  }
  return {
    ...entry,
    weeklyHits,
    sources,
    status: latest.status,
    selectionProblem: latest.selectionProblem,
  };
}
export const commit = Effect.fn("TasteChanges.commit")(function* (
  patch: Patch,
  intent?: WriteIntent,
) {
  const db = yield* SqlClient.SqlClient;
  const reverse = intent?.action === "undo";
  const restoring = reverse || intent?.action === "redo";
  const from = reverse ? patch.after : patch.before,
    to = reverse ? patch.before : patch.after;
  const ids = [...new Set([...from, ...to].map((r) => r.id))].sort();
  yield* db.withTransaction(
    Effect.gen(function* () {
      const current = (yield* Effect.forEach(ids, (id) => getRaw(db, id))).flat();
      const live = yield* Effect.forEach(current, snapshot);
      const target = yield* Effect.forEach(to, snapshot);
      if (
        intent?.resume &&
        (intent.requestId === patch.committedRequest ||
          (!patch.kind && matches(live, target, restoring)))
      )
        return;
      if (!matches(live, yield* Effect.forEach(from, snapshot), restoring))
        return yield* error("避坑条目已有后续更改。");
      const [count] = yield* db<{
        n: number;
      }>`SELECT count(*) n FROM vibeboss_taste_entries WHERE json_extract(body,'$.supersededBy') IS NULL`;
      const active = (rows: Snapshot[]) => rows.filter((r) => !r.entry.supersededBy).length;
      if ((count?.n ?? 0) - active(live) + active(target) > 200)
        return yield* error("恢复后将超过 200 条。");
      const at = DateTime.formatIso(yield* DateTime.now);
      let restored = target.map(({ row, entry }) => {
        const latest = live.find((c) => c.row.id === row.id)?.entry;
        // Only a pending proposal can have observations between planning and committing.
        // Automatic edits are prepared and committed within a single transaction.
        if (!restoring)
          return intent && latest
            ? { ...row, body: json(observed(entry, latest, patch, false)) }
            : row;
        if ((!latest && row.id !== patch.entryId) || patch.kind === "duplicate") return row;
        const next = latest ? observed(entry, latest, patch, reverse) : entry;
        const retiring =
          reverse && patch.kind === "supersede"
            ? live.find((c) => c.row.id === patch.entryId)?.entry
            : null;
        const retired = retiring
          ? [...(latest?.retired ?? []), ...(retiring.retired ?? []), retiring].filter(
              (e) => e.id !== entry.id,
            )
          : [];
        const body = json({
          ...next,
          ...(retiring
            ? {
                retired: [...new Map(retired.map(({ id, title }) => [id, { id, title }])).values()],
              }
            : {}),
          undoVersion: entry.undoVersion ?? entry.version,
          version: Math.max(entry.version, latest?.version ?? 0) + 1,
          updatedAt: at,
        });
        return { ...row, body };
      });
      yield* applyLinks(db, patch, reverse, from, to);
      if (patch.kind === "duplicate" && patch.source) {
        const latest = live[0]!.entry;
        const { sources } = observed(latest, latest, patch, reverse);
        // A restored row may carry an older logical undoVersion. Snapshot the actual
        // source-only UPDATE, not a reconstruction from public fields.
        restored = [
          ...(yield* db<Raw>`UPDATE vibeboss_taste_entries SET body=json_set(body,'$.sources',json(${json(sources)})) WHERE id=${patch.entryId} RETURNING id,body,scene_checked`),
        ];
      } else {
        for (const id of ids) yield* db`DELETE FROM vibeboss_taste_entries WHERE id=${id}`;
        for (const row of restored)
          yield* db`INSERT INTO vibeboss_taste_entries(id,body,scene_checked) VALUES(${row.id},${row.body},${row.scene_checked})`;
      }
      // Refresh snapshots atomically with the operation token, including source-only changes.
      patch.before = reverse ? restored : current;
      patch.after = reverse ? current : restored;
      if (intent) {
        patch.committedRequest = intent.requestId;
        yield* intent.saveIntent;
      }
    }),
  );
  yield* notifyChanges.get(db) ?? Effect.void;
});

export const notifyChanges = new WeakMap<SqlClient.SqlClient, Effect.Effect<void>>();
export const syncFields = ({ scene, title, avoid, want, recallWhen, exception }: TasteEntry) => ({
  kind: "pitfall" as const,
  scene,
  title,
  avoid,
  want,
  recallWhen,
  ...(exception === undefined ? {} : { exception }),
});

// This path must never invoke normal insertion's eviction policy. Keep local observations
// and manual/blocked associations. The next local link rebuild sees the new version.
export const syncEntry = Effect.fn("TasteChanges.sync")(function* (
  db: SqlClient.SqlClient,
  id: string,
  expected: string | null,
  fields: ReturnType<typeof syncFields> | null,
) {
  yield* db.withTransaction(
    Effect.gen(function* () {
      const before = yield* Store.get(db, id);
      const live = before && !before.supersededBy ? before : null;
      if ((live ? json(syncFields(live)) : null) !== expected || (before?.supersededBy && !fields))
        return yield* error("避坑记忆已更新。");
      if (!live && fields) {
        const [count] = yield* db<{
          n: number;
        }>`SELECT COUNT(*) n FROM vibeboss_taste_entries WHERE json_extract(body,'$.supersededBy') IS NULL`;
        if ((count?.n ?? 0) >= 200) return yield* error("避坑记忆已达到 200 条上限。");
      }
      yield* db`DELETE FROM vibeboss_taste_links WHERE (left_id=${id} OR right_id=${id}) AND origin='automatic'`;
      if (!fields) {
        yield* db`DELETE FROM vibeboss_taste_entries WHERE id=${id}`;
        return;
      }
      const { kind: _kind, ...shared } = fields;
      const at = DateTime.formatIso(yield* DateTime.now);
      if (before) {
        yield* db`UPDATE vibeboss_taste_entries SET body=json_patch(json_remove(body,'$.linksChecked','$.question','$.exception','$.supersededBy','$.supersessionId'),${json({ ...shared, updatedAt: at, version: before.version + 1 })}),scene_checked=${Number(!!shared.scene)} WHERE id=${id}`;
      } else {
        const entry: TasteEntry = {
          ...shared,
          id,
          version: 1,
          createdAt: at,
          updatedAt: at,
          status: "watch",
          scriptable: null,
          revisions: 0,
          selectionProblem: false,
          author: "user",
          editedByUser: false,
          sources: [],
          weeklyHits: [],
        };
        yield* db`INSERT INTO vibeboss_taste_entries(id,body,scene_checked) VALUES(${id},${json(entry)},${Number(!!shared.scene)})`;
      }
    }),
  );
  yield* notifyChanges.get(db) ?? Effect.void;
});
