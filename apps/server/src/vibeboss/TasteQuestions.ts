import { isTasteScene, type VibeBossError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import * as Store from "./TasteStore.ts";
import { JUDGMENT_QUESTIONS } from "./TastePrompts.ts";

const RULE_VERSION = 1;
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
    WHERE scene_checked=1 AND json_extract(body,'$.scene') IS NOT NULL AND (
      json_extract(body,'$.judgment.entryVersion') IS NOT json_extract(body,'$.version')
      OR json_extract(body,'$.judgment.ruleVersion') IS NOT ${RULE_VERSION}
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
          const judgment = encode({
            entryVersion: entry.version,
            ruleVersion: RULE_VERSION,
            question: valid[0]!.question,
          });
          yield* db`UPDATE vibeboss_taste_entries SET body=json_set(body,'$.judgment',json(${judgment}))
          WHERE id=${entry.id} AND scene_checked=1 AND json_extract(body,'$.version')=${entry.version}`;
        }
      }),
    );
  }
});
