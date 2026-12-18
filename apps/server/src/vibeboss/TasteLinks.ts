// oxlint-disable effecttsgo/node-builtin-import -- give each manual edit and backfill its own operation id.
import * as NodeCrypto from "node:crypto";
import { type TasteEntry, type TasteSetRelation, VibeBossError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import * as Store from "./TasteEntries.ts";
import { RELATED } from "./TastePrompts.ts";

type Db = SqlClient.SqlClient;
export type Link = {
  left_id: string;
  right_id: string;
  origin: "automatic" | "manual" | "blocked";
  reason: string;
  operation_id: string;
};
export const suggestion = Schema.Struct({
  id: Schema.NonEmptyString,
  reason: Schema.Trim.check(Schema.isNonEmpty(), Schema.isMaxLength(240)),
});
export type Suggested = typeof suggestion.Type;
const error = (detail: string) => new VibeBossError({ detail });
const pair = (a: string, b: string) =>
  a < b ? { left_id: a, right_id: b } : { left_id: b, right_id: a };
export const connected = (db: Db, id: string) =>
  db<Link>`SELECT * FROM vibeboss_taste_links WHERE left_id=${id} OR right_id=${id}`;
// Re-read after the model returns: links can be disconnected without changing
// either endpoint's public version. Never walk outward from the result.
export const neighbors = Effect.fn("TasteLinks.neighbors")(
  function* (db: Db, seeds: readonly string[], entries: readonly TasteEntry[]) {
    const edges = new Map<string, TasteEntry[]>();
    if (!seeds.length) return edges;
    const byId = new Map(entries.filter(Store.isActive).map((e) => [e.id, e]));
    const rows = yield* db<{
      seed: string;
      peer: string;
      source_version: number;
      peer_version: number;
    }>`WITH edges(seed,peer) AS (
    SELECT left_id,right_id FROM vibeboss_taste_links WHERE origin!='blocked' AND left_id IN ${db.in(seeds)}
    UNION ALL SELECT right_id,left_id FROM vibeboss_taste_links WHERE origin!='blocked' AND right_id IN ${db.in(seeds)}
  ) SELECT seed,peer,json_extract(s.body,'$.version') source_version,json_extract(p.body,'$.version') peer_version
    FROM edges JOIN vibeboss_taste_entries s ON s.id=seed JOIN vibeboss_taste_entries p ON p.id=peer
    WHERE s.scene_checked=1 AND p.scene_checked=1 AND json_extract(s.body,'$.supersededBy') IS NULL
      AND json_extract(p.body,'$.supersededBy') IS NULL ORDER BY seed,peer`;
    for (const row of rows) {
      const peer = byId.get(row.peer);
      if (
        !peer ||
        peer.exception?.trim() ||
        peer.version !== row.peer_version ||
        byId.get(row.seed)?.version !== row.source_version
      )
        continue;
      const peers = edges.get(row.seed) ?? [];
      peers.push(peer);
      edges.set(row.seed, peers);
    }
    return edges;
  },
  Effect.orElseSucceed(() => new Map<string, TasteEntry[]>()),
);

export const other = (row: Link, id: string) => (row.left_id === id ? row.right_id : row.left_id);
export const put = (
  db: Db,
  row: Link,
) => db`INSERT INTO vibeboss_taste_links(left_id,right_id,origin,reason,operation_id)
  VALUES(${row.left_id},${row.right_id},${row.origin},${row.reason},${row.operation_id})
  ON CONFLICT(left_id,right_id) DO UPDATE SET origin=excluded.origin,reason=excluded.reason,operation_id=excluded.operation_id`;
export const remove = (db: Db, row: Link) =>
  db`DELETE FROM vibeboss_taste_links WHERE left_id=${row.left_id} AND right_id=${row.right_id}`;
export const automatic = (id: string, relation: Suggested, operation_id: string): Link => ({
  ...pair(id, relation.id),
  origin: "automatic",
  reason: relation.reason,
  operation_id,
});
const ref = ({ id, title, version }: TasteEntry) => ({ id, title, version });

export const detail = Effect.fn("TasteLinks.detail")(function* (
  db: Db,
  id: string,
  ownerSources: boolean,
) {
  return yield* db.withTransaction(
    Effect.gen(function* () {
      const entries = yield* Store.entries(db);
      const entry = entries.find((e) => e.id === id);
      if (!entry) return yield* error("找不到这条避坑记忆。");
      const replacement = entries.find((e) => e.id === entry.supersededBy);
      const links = yield* connected(db, id);
      const relations = links.flatMap((row) => {
        const peer = entries.find((e) => e.id === other(row, id));
        return row.origin !== "blocked" && peer && Store.isActive(peer)
          ? [{ ...ref(peer), origin: row.origin, reason: row.reason }]
          : [];
      });
      const [restore] =
        replacement && Store.isActive(replacement)
          ? yield* db<{
              token: string | null;
            }>`SELECT json_extract(body,'$.supersessionId') token FROM vibeboss_taste_entries WHERE id=${id}`
          : [];
      return {
        entry: ownerSources ? entry : { ...entry, sources: [] },
        replacement: replacement ? ref(replacement) : null,
        replaces: entries.filter((e) => e.supersededBy === id).map(ref),
        relations,
        restoreId: restore?.token ?? null,
      };
    }),
  );
});
export const setRelation = (db: Db, input: typeof TasteSetRelation.Type) =>
  db.withTransaction(
    Effect.gen(function* () {
      const a = yield* Store.get(db, input.id),
        b = yield* Store.get(db, input.relatedId);
      if (
        !a ||
        !b ||
        a.id === b.id ||
        !Store.isActive(a) ||
        !Store.isActive(b) ||
        a.version !== input.expectedVersion ||
        b.version !== input.expectedRelatedVersion
      )
        return yield* error("关联的避坑记忆已改变，请刷新。");
      yield* put(db, {
        ...pair(a.id, b.id),
        origin: input.connected ? "manual" : "blocked",
        reason: input.reason ?? "",
        operation_id: NodeCrypto.randomUUID(),
      });
    }),
  );

const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const read = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      results: Schema.Array(
        Schema.Struct({ id: Schema.NonEmptyString, related: Schema.Array(suggestion) }),
      ),
    }),
  ),
);
export const LINK_RULE = 1;
export const content = ({
  id,
  version,
  scene,
  title,
  avoid,
  want,
  recallWhen,
  exception,
}: TasteEntry) => ({ id, version, scene, title, avoid, want, recallWhen, exception });

// A successful empty answer is durable. A missing, stale or invalid answer remains pending.
export const backfill = Effect.fn("TasteLinks.backfill")(function* (
  db: Db,
  ask: (prompt: string) => Effect.Effect<string, VibeBossError>,
) {
  const entries = (yield* Store.entries(db)).filter(Store.isActive);
  const versions = new Map(entries.map((e) => [e.id, e.version]));
  const rows = yield* db<{
    id: string;
    version: number;
  }>`SELECT id,json_extract(body,'$.linksChecked.version') version
    FROM vibeboss_taste_entries WHERE json_extract(body,'$.linksChecked.rule')=${LINK_RULE}`;
  const done = new Map(rows.map((row) => [row.id, row.version]));
  const pending = entries.filter((e) => done.get(e.id) !== e.version);
  const catalog = entries.map(({ id, title, scene, recallWhen, exception }) => ({
    id,
    title,
    scene,
    recallWhen,
    exception,
  }));
  for (let i = 0; i < pending.length; i += 8) {
    const batch = pending.slice(i, i + 8).map(content);
    const results =
      entries.length < 2
        ? batch.map(({ id }) => ({ id, related: [] }))
        : (yield* read(yield* ask(RELATED + "\n" + encode({ batch, catalog })))).results;
    yield* db.withTransaction(
      Effect.gen(function* () {
        const live = new Map(
          (yield* Store.entries(db)).filter(Store.isActive).map((e) => [e.id, e.version]),
        );
        const valid = (id: string) => versions.has(id) && versions.get(id) === live.get(id);
        const operation = NodeCrypto.randomUUID();
        for (const entry of batch) {
          const answers = results.filter((a) => a.id === entry.id);
          const reply = answers[0];
          if (
            !valid(entry.id) ||
            answers.length !== 1 ||
            !reply ||
            reply.related.some((r) => r.id === entry.id || !valid(r.id))
          )
            continue;
          for (const candidate of reply.related) {
            const row = automatic(entry.id, candidate, operation);
            // Never overwrite an explicit disconnection, a manual edge or another batch's pair.
            yield* db`INSERT OR IGNORE INTO vibeboss_taste_links(left_id,right_id,origin,reason,operation_id)
            VALUES(${row.left_id},${row.right_id},'automatic',${row.reason},${operation})`;
          }
          yield* db`UPDATE vibeboss_taste_entries SET body=json_set(body,'$.linksChecked',
          json_object('version',${entry.version},'rule',${LINK_RULE})) WHERE id=${entry.id}`;
        }
      }),
    );
  }
});
