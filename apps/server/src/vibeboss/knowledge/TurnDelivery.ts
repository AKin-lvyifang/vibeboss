// oxlint-disable effecttsgo/node-builtin-import -- delivery ids and the final synchronous Markdown read before dispatch.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import type { TurnContext } from "../TasteContext.ts";
import type { Input, Selection } from "../TurnMemory.ts";
import { digest, parseGenerated, plainBody } from "./GeneratedFormat.ts";
import { evidence, pack, type Group, type Point } from "./TurnPoints.ts";

// No asynchronous boundary between this read, packing, the attempt guard
// and handing the prompt to the provider. Never follow a replaced path.
function latest(point: Point): Point | null {
  const file = NodePath.join(point.root, point.path);
  try {
    if (NodeFS.realpathSync(file) !== file || !NodeFS.lstatSync(file).isFile()) return null;
    const text = NodeFS.readFileSync(file, "utf8");
    const hash = digest(text);
    if (hash === point.digest) return point;
    const parsed = parseGenerated(text);
    // A changed identity, source or dependency needs a fresh resolution.
    // A body edit alone can safely reuse the validated citations.
    if (
      !parsed ||
      parsed.header.kind !== "point" ||
      evidence(parsed.header, parsed.links) !== point.evidence
    )
      return null;
    const body = plainBody(parsed.body);
    return body
      ? {
          ...point,
          body,
          digest: hash,
          revision: Math.max(point.revision + 1, parsed.header.revision),
        }
      : null;
  } catch {
    return null;
  }
}

function* refresh(groups: Group[]) {
  const verified = new Map<string, Point | null>();
  for (const group of groups) {
    const points: Point[] = [];
    for (const original of group.points) {
      const id = original.entry_id;
      if (!verified.has(id)) verified.set(id, latest(original));
      const point = verified.get(id);
      if (!point) break;
      points.push(point);
    }
    if (points.length === group.points.length) yield { ...group, points };
  }
}

const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
export const prepare = Effect.fn("KnowledgeTurn.prepareDelivery")(function* (
  sql: SqlClient.SqlClient,
  library: string,
  input: Pick<Input, "attemptId" | "boundary"> & { run: Pick<Input["run"], "id" | "threadId"> },
  context: Pick<TurnContext, "target" | "priorAttempts">,
  groups: Group[],
  method: "name" | "judge" | "fallback",
  started: number,
  current: () => boolean,
) {
  const { threadId, id: runId } = input.run;
  const { target, priorAttempts } = context;
  if (!target || target.attemptId !== input.attemptId || !groups.length) return null;
  const present = new Map<string, Set<string>>();
  if (target.nativeThreadId && priorAttempts && Object.keys(priorAttempts).length) {
    const rows = yield* sql<{
      entry_id: string;
      digest: string;
    }>`SELECT d.entry_id,d.digest FROM json_each(${encode(priorAttempts)}) p
     JOIN vibeboss_kb_deliveries d ON d.library=${library} AND d.thread_id=${threadId}
       AND d.run_id=p.key AND d.attempt_id=p.value
     WHERE d.delivered=1 AND d.provider_thread_id=${target.providerThreadId} AND d.native_thread_id=${target.nativeThreadId}
       AND d.boundary=${input.boundary} AND d.compaction_id IS ${target.compactionId}
       AND d.reset_run_id IS ${target.resetRunId}`;
    for (const row of rows) {
      const versions = present.get(row.entry_id) ?? new Set<string>();
      versions.add(row.digest);
      present.set(row.entry_id, versions);
    }
  }
  const id = NodeCrypto.randomUUID();
  const latency = Math.max(0, (yield* DateTime.now).epochMilliseconds - started);
  return (chars: number, bytes: number): Selection | null => {
    if (!current()) return null;
    const { note, selected } = pack(refresh(groups), present, chars, bytes);
    if (!selected.length) return null;
    let dropped = false;
    const record = (delivered: number) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            if (dropped) return;
            const at = DateTime.formatIso(yield* DateTime.now);
            for (const point of selected)
              yield* sql`INSERT INTO vibeboss_kb_deliveries(library,thread_id,run_id,attempt_id,delivery_id,provider_thread_id,native_thread_id,
          boundary,compaction_id,reset_run_id,entry_id,revision,digest,method,latency_ms,delivered_at,delivered)
          VALUES(${library},${threadId},${runId},${target.attemptId},${id},${target.providerThreadId},${target.nativeThreadId},
            ${input.boundary},${target.compactionId},${target.resetRunId},${point.entry_id},${point.revision},${point.digest},${method},${latency},${at},${delivered})
          ON CONFLICT DO NOTHING`;
          }),
        )
        .pipe(Effect.catch(() => Effect.logWarning("Could not record knowledge delivery")));
    const retract = Effect.gen(function* () {
      dropped = true;
      yield* sql`DELETE FROM vibeboss_kb_deliveries WHERE library=${library} AND thread_id=${threadId}
        AND run_id=${runId} AND attempt_id=${target.attemptId} AND delivery_id=${id}`;
    }).pipe(Effect.catch(() => Effect.logWarning("Could not retract knowledge delivery")));
    return { note, current, accepted: record(1), pending: () => record(0), dropped: retract };
  };
});
