// oxlint-disable effecttsgo/node-builtin-import -- Standalone eval reads arguments and writes a local report.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import {
  decodeJsonReply,
  TranscriptionPostProcessingOutput,
} from "@t3tools/provider-core/server/textGenerationOperations";
import * as Memory from "../../apps/server/src/vibeboss/PersonalMemory.ts";
import { REPLY_FORMAT } from "../../apps/server/src/vibeboss/PersonalMemoryWorker.ts";
import { TEXT_GENERATOR_DRIVERS } from "../../apps/server/src/textGeneration/textGeneratorDrivers.ts";
import * as Tidy from "../../apps/server/src/vibeboss/PersonalMemoryTidy.ts";
import { cases, passesCase } from "./cases.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    out: { type: "string" },
    model: { type: "string" },
    case: { type: "string" },
    samples: { type: "string", default: "3" },
    baseline: { type: "string" },
  },
});
const { out, model } = values;
const selected = cases.filter((c) => !values.case || c.id === values.case);
const samples = Number(values.samples);
if (!out || !model || !selected.length || !Number.isSafeInteger(samples) || samples < 1)
  throw new Error(
    "Supply --out <directory> --model <model> [--case id] [--samples n] [--baseline results.json].",
  );
const connection = {
  baseUrl: process.env.PERSONAL_MEMORY_EVAL_URL ?? "https://api.openai.com/v1",
  apiKey: process.env.PERSONAL_MEMORY_EVAL_KEY ?? "",
  label: "Personal memory eval API",
};
const Row = Schema.Struct({
  id: Schema.String,
  model: Schema.String,
  sample: Schema.Int,
  status: Schema.Literals(["passed", "failed", "unavailable"]),
  detail: Schema.String,
  document: Schema.NullOr(Schema.String),
});
type Row = typeof Row.Type;
const baseline = values.baseline
  ? Schema.decodeSync(Schema.fromJsonString(Schema.Array(Row)))(
      await NodeFSP.readFile(values.baseline, "utf8"),
    )
  : [];
if (baseline.some((row) => row.model !== model)) throw new Error("Baseline uses another model.");
class Unavailable extends Schema.TaggedError<Unavailable>()("Unavailable", {
  message: Schema.String,
}) {}
const isUnavailable = Schema.is(Unavailable);

async function ask(prompt: string, modelId: string) {
  if (!process.env.PERSONAL_MEMORY_EVAL_URL && !connection.apiKey)
    throw new Unavailable({ message: "Set PERSONAL_MEMORY_EVAL_URL or PERSONAL_MEMORY_EVAL_KEY." });
  const reply = await Effect.runPromise(
    TEXT_GENERATOR_DRIVERS.openaiCompatible
      .generate(connection, modelId, prompt + REPLY_FORMAT)
      .pipe(Effect.provide(FetchHttpClient.layer), Effect.result),
  );
  if (reply._tag === "Failure") throw new Unavailable({ message: reply.failure.detail });
  const decoded = await Effect.runPromise(
    decodeJsonReply(
      {
        operation: "generateTranscriptionPostProcessing",
        outputSchema: TranscriptionPostProcessingOutput,
      },
      connection.label,
      reply.success,
    ).pipe(Effect.result),
  );
  if (decoded._tag === "Failure")
    throw new Error(decoded.failure.detail + " Raw model reply: " + reply.success.slice(0, 1000));
  return decoded.success.transcription;
}

async function sampleCase(fixture: (typeof cases)[number], modelId: string) {
  const tidy = fixture.id.startsWith("tidy-");
  const batches = Memory.batchMessages(
    fixture.messages.map((text, i) => ({
      threadId: String(i),
      title: "合成对话",
      createdAt: String(i),
      text,
    })),
  );
  const candidates: Memory.Candidate[] = [];
  for (const batch of batches) {
    const parsed = Memory.parseCandidates(await ask(Memory.extractPrompt(batch), modelId));
    if (!Array.isArray(parsed)) throw new Error(parsed.error);
    candidates.push(...parsed);
  }
  if (tidy) {
    if (!candidates.length) return fixture.current;
    const answer = await ask(
      Tidy.tidyPrompt(
        fixture.current,
        candidates,
        Memory.exclusions(
          { leadRules: "", members: [], perAgent: { agent: fixture.declarations } },
          [],
        ),
      ),
      modelId,
    );
    const doc = Tidy.applyTidyAnswer(answer, fixture.current, Memory.HARD_LIMIT);
    if (doc !== null && typeof doc !== "string") throw new Error(doc.error);
    return doc ?? fixture.current;
  }
  const answer = await ask(
    Memory.mergePrompt({
      current: fixture.current,
      protectedLines: [],
      candidates,
      exclusions: Memory.exclusions(
        { leadRules: "", members: [], perAgent: { agent: fixture.declarations } },
        [],
      ),
    }),
    modelId,
  );
  const doc = Memory.parseMergeAnswer(answer, fixture.current, [], "user");
  if (doc !== null && typeof doc !== "string") throw new Error(doc.error);
  return doc;
}

const rows: Row[] = [];
for (const fixture of selected) {
  for (let sample = 1; sample <= samples; sample++) {
    let document: string | null = null;
    let status: Row["status"];
    let detail = "";
    try {
      document = await sampleCase(fixture, model);
      status = passesCase(fixture, document) ? "passed" : "failed";
    } catch (error) {
      status = isUnavailable(error) ? "unavailable" : "failed";
      detail = error instanceof Error ? error.message : String(error);
    }
    rows.push({ id: fixture.id, model, sample, status, detail, document });
    if (status === "unavailable") break;
  }
}
await NodeFSP.mkdir(out, { recursive: true });
await NodeFSP.writeFile(NodePath.join(out, "results.json"), JSON.stringify(rows, null, 2) + "\n");
const summary = selected.map(({ id }) => {
  const counts = (data: readonly Row[]) =>
    ["passed", "failed", "unavailable"]
      .map((status) => data.filter((r) => r.id === id && r.status === status).length)
      .join("/");
  return id + " " + counts(rows) + (values.baseline ? " (baseline " + counts(baseline) + ")" : "");
});
const report =
  [
    "model " + model + "; passed/failed/unavailable",
    ...summary,
    ...new Set(rows.map((r) => r.detail).filter(Boolean)),
  ].join("\n") + "\n";
await NodeFSP.writeFile(NodePath.join(out, "summary.txt"), report);
process.stdout.write(report);
if (rows.some((row) => row.status !== "passed")) process.exitCode = 1;
