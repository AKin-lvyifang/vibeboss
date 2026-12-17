import { isTasteScene, type TasteEntry, type VibeBossError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import * as Store from "./TasteEntries.ts";
import { JUDGMENT_QUESTIONS } from "./TastePrompts.ts";

const RULE_VERSION = 1;
export const judgmentFor = (entryVersion: number, question: string, generalUi?: boolean) => ({
  ...(generalUi === undefined ? {} : { generalUi }),
  entryVersion,
  ruleVersion: RULE_VERSION,
  question,
});
const BATCH_SIZE = 8;
const decode = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      questions: Schema.Array(Schema.Unknown),
    }),
  ),
);
const readQuestion = Schema.decodeUnknownOption(
  Schema.Struct({
    id: Schema.NonEmptyString,
    generalUi: Schema.optionalKey(Schema.Boolean),
    question: Schema.Trim.check(Schema.isNonEmpty(), Schema.isMaxLength(600)),
  }),
);
const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

/** Keep generated questions out of public entries and out of the model's next input. */
export const backfillQuestions = Effect.fn("TasteQuestions.backfill")(function* (
  db: SqlClient.SqlClient,
  ask: (prompt: string) => Effect.Effect<string, VibeBossError>,
) {
  const rows = yield* db<{ body: string }>`SELECT body FROM vibeboss_taste_entries
    WHERE scene_checked=1 AND json_extract(body,'$.supersededBy') IS NULL AND json_extract(body,'$.scene') IS NOT NULL AND (
      json_extract(body,'$.judgment.entryVersion') IS NOT json_extract(body,'$.version')
      OR json_extract(body,'$.judgment.ruleVersion') IS NOT ${RULE_VERSION}
      OR (json_extract(body,'$.scene')='ui' AND json_type(body,'$.judgment.generalUi') IS NULL)
      OR coalesce(length(trim(json_extract(body,'$.judgment.question'))),0)=0
    ) ORDER BY rowid DESC`;
  const entries = yield* Effect.forEach(rows, (row) => Store.readLegacy(row.body));
  const pending = entries.filter((e) => isTasteScene(e.scene));
  for (let i = 0; i < pending.length; i += BATCH_SIZE) {
    const batch = pending
      .slice(i, i + BATCH_SIZE)
      .map(({ id, version, scene, title, avoid, want, recallWhen, exception }) => ({
        id,
        version,
        scene,
        title,
        avoid,
        want,
        recallWhen,
        exception,
      }));
    const reply = yield* decode(yield* ask(JUDGMENT_QUESTIONS + "\n" + encode(batch)));
    const answers = reply.questions.flatMap((row) => Option.toArray(readQuestion(row)));
    yield* db.withTransaction(
      Effect.gen(function* () {
        for (const entry of batch) {
          const valid = answers.filter((a) => a.id === entry.id);
          if (valid.length !== 1) continue;
          const judgment = encode(
            judgmentFor(entry.version, valid[0]!.question, valid[0]!.generalUi ?? false),
          );
          yield* db`UPDATE vibeboss_taste_entries SET body=json_set(body,'$.judgment',json(${judgment}))
          WHERE id=${entry.id} AND scene_checked=1 AND json_extract(body,'$.version')=${entry.version}`;
        }
      }),
    );
  }
});

// Read the private cache separately. A backfill neither changes the public version nor refreshes it.
export const preparedQuestions = Effect.fn("TasteQuestions.prepared")(function* (
  db: SqlClient.SqlClient,
  entries: readonly TasteEntry[],
) {
  const rows = yield* db<{
    id: string;
    version: number;
    question: string;
    general: number;
  }>`SELECT id,
    json_extract(body,'$.version') AS version, json_extract(body,'$.judgment.question') AS question,
    json_type(body,'$.judgment.generalUi')='true' AS general
    FROM vibeboss_taste_entries WHERE scene_checked=1 AND json_extract(body,'$.supersededBy') IS NULL
    AND json_extract(body,'$.judgment.entryVersion')=json_extract(body,'$.version')
    AND json_extract(body,'$.judgment.ruleVersion')=${RULE_VERSION}`;
  const byId = new Map(rows.map((row) => [row.id, row]));
  // Only actual endpoints need an additional veto question. Reuse this pair,
  // and never promote a linked, non-general entry to a design signal.
  const linked = new Set(
    (yield* db<{
      id: string;
    }>`SELECT left_id AS id FROM vibeboss_taste_links WHERE origin!='blocked'
      UNION SELECT right_id FROM vibeboss_taste_links WHERE origin!='blocked'`).map((r) => r.id),
  );
  const questions: (readonly [string, string])[] = [];
  for (const entry of entries) {
    const row = byId.get(entry.id);
    const valid = row && row.version === entry.version && Option.isSome(readQuestion(row));
    if (valid)
      questions.push([
        `entry:${entry.id}`,
        "只考虑当前智能体这一轮的工作，排除仅在引用或成员交回中出现的内容。" + row.question,
      ]);
    // Keep applicability and explicit contradictions separate. A low applicability
    // score is exactly the case where a genuine design assignment can help.
    const general = valid && row.general === 1 && entry.scene === "ui";
    if ((general || linked.has(entry.id)) && !entry.exception?.trim()) {
      questions.push([
        (general ? "conflict:" : "relatedConflict:") + entry.id,
        "用户本轮是否明确要求违反下列要求，或明确排除这类工作？仅引用、未提及或未说明做法都答否。要求仅供判断：" +
          encode({ when: entry.recallWhen, want: entry.want, avoid: entry.avoid }),
      ]);
    }
  }
  return questions;
});
