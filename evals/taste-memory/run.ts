import * as NodeUtil from "node:util";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { CodexSettings, ProviderInstanceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Config from "../../apps/server/src/config.ts";
import { makeCodexTextGeneration } from "../../apps/server/src/textGeneration/CodexTextGeneration.ts";
import { runJudgeCases } from "./judge.ts";
import { cases } from "./cases.ts";
const encodeResults = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const decodeSettings = Schema.decodeEffect(CodexSettings);
const { values } = NodeUtil.parseArgs({
  options: {
    out: { type: "string" },
    model: { type: "string" },
    case: { type: "string" },
    samples: { type: "string", default: "3" },
    baseline: { type: "string" },
    protocol: { type: "string" },
  },
});
const fixtures = cases.filter((c) => !values.case || c.id === values.case);
const samples = Number(values.samples);
if (
  !values.out ||
  !values.model ||
  !fixtures.length ||
  !Number.isSafeInteger(samples) ||
  samples < 1
)
  throw Error("Supply --out <directory> --model <model> [--case id] [--samples n].");
const out = values.out,
  model = values.model;
const runTextCases = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem,
    path = yield* Path.Path,
    cwd = yield* fs.makeTempDirectoryScoped({ prefix: "taste-eval-" });
  const service = yield* makeCodexTextGeneration(yield* decodeSettings({}));
  const rows = [];
  const baseline = values.baseline
    ? yield* fs.readFileString(values.baseline).pipe(
        Effect.flatMap(
          Schema.decodeEffect(
            Schema.fromJsonString(
              Schema.Array(
                Schema.Struct({
                  id: Schema.String,
                  sample: Schema.Int,
                  passed: Schema.Boolean,
                  output: Schema.NullOr(Schema.String),
                }),
              ),
            ),
          ),
        ),
      )
    : null;
  for (const fixture of fixtures) {
    for (let sample = 1; sample <= samples; sample++) {
      const response = yield* service
        .generateTranscriptionPostProcessing({
          cwd,
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model },
          prompt:
            fixture.prompt +
            "\nReturn your entire answer inside the transcription field of the required output object.",
        })
        .pipe(Effect.result);
      const output = response._tag === "Success" ? response.success.transcription : null;
      const passed = output !== null && fixture.passes(output);
      rows.push({
        id: fixture.id,
        sample,
        model,
        passed,
        status: output === null ? "unavailable" : passed ? "passed" : "failed",
        output,
        baseline:
          baseline?.find(
            (row) => row.id === fixture.id && row.sample === sample && row.output !== null,
          )?.passed ?? null,
      });
      yield* Effect.log(
        fixture.id +
          " " +
          sample +
          ": " +
          (output === null ? "provider unavailable" : passed ? "passed" : "failed"),
      );
      if (output === null) break;
    }
  }
  yield* fs.makeDirectory(out, { recursive: true });
  yield* fs.writeFileString(path.join(out, "results.json"), yield* encodeResults(rows));
  if (rows.some((r) => !r.passed)) process.exitCode = 1;
}).pipe(
  Effect.provide(
    Config.layerTest(process.cwd(), { prefix: "taste-eval-state-" }).pipe(
      Layer.provideMerge(
        Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, FetchHttpClient.layer),
      ),
    ),
  ),
  Effect.scoped,
);

if (values.protocol === "systemone" || values.protocol === "openaiCompatible") {
  await runJudgeCases(out, model, values.protocol, samples);
} else if (values.protocol === undefined) {
  await Effect.runPromise(runTextCases);
} else {
  throw new Error("Choose --protocol systemone or openaiCompatible.");
}
