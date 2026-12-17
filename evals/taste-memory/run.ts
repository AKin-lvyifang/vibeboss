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
import { database, directory, sample, read } from "./sample.ts";
import {
  captureSignals,
  conditionFile,
  dataset,
  parseArms,
  replay,
  type Replay,
} from "./replay.ts";
import { fresh, openSnapshot } from "./fresh.ts";
import { packets, freeze } from "./label.ts";
import { score } from "./score.ts";
import { acceptance } from "./acceptance.ts";
import { cases } from "./cases.ts";
const encodeResults = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const decodeSettings = Schema.decodeEffect(CodexSettings);
const { values, positionals } = NodeUtil.parseArgs({
  allowPositionals: true,
  options: {
    out: { type: "string" },
    model: { type: "string" },
    case: { type: "string" },
    samples: { type: "string" },
    cutoff: { type: "string" },
    since: { type: "string" },
    split: { type: "string" },
    online: { type: "boolean" },
    arms: { type: "string" },
    conditions: { type: "string" },
    union: { type: "string" },
    "scene-gate": { type: "string" },
    "item-thresholds": { type: "string" },
    signals: { type: "boolean" },
    dual: { type: "boolean" },
    "v2-source": { type: "string" },
    "max-chars": { type: "string" },
    "scene-threshold": { type: "string" },
    "item-threshold": { type: "string" },
    baseline: { type: "string" },
    snapshot: { type: "string" },
    complement: { type: "string" },
    protocol: { type: "string" },
  },
});
function loadPrivateRun(dir: string, command: string, saved?: Replay) {
  const sampleInfo = read<{ split: string; snapshot?: string }>(dir, "sample.json");
  const db = sampleInfo.split === "fresh" ? openSnapshot(sampleInfo.snapshot) : database();
  try {
    const arms = command === "replay" ? parseArms(values.arms) : [];
    const file = conditionFile(values.conditions ?? saved?.conditionsFile, arms);
    const data = dataset(db, dir, file);
    const signals = command === "replay" ? captureSignals(db, dir, data) : undefined;
    return { data, signals };
  } finally {
    db.close();
  }
}

async function recall(command: string) {
  const dir = directory(values.out);
  if (
    positionals.length !== 1 ||
    !["fresh", "sample", "replay", "label", "freeze", "score", "acceptance"].includes(command)
  )
    throw Error("Unknown recall command.");
  if (command === "fresh") {
    if (
      Object.keys(values).some(
        (key) =>
          !["out", "snapshot", "complement", "baseline", "since", "cutoff", "samples"].includes(
            key,
          ),
      )
    )
      throw Error("Fresh sampling is offline only.");
    return fresh(dir, values);
  }
  if (values.snapshot || values.complement) throw Error("Use fresh to sample a snapshot.");
  if (command === "acceptance") {
    if (Object.keys(values).some((key) => !["out", "baseline", "signals"].includes(key)))
      throw Error(
        "Acceptance uses fixed settings. Supply --baseline, --out and optionally --signals.",
      );
    return acceptance(directory(values.baseline), dir, !!values.signals);
  }
  if (command === "sample") {
    const db = database();
    try {
      return sample(db, dir, values);
    } finally {
      db.close();
    }
  }
  const saved = command === "score" ? read<Replay>(dir, "scores.json") : undefined;
  const { data, signals } = loadPrivateRun(dir, command, saved);
  if (command === "replay")
    return {
      ...(await replay(data, dir, {
        ...values,
        v2Source: values["v2-source"],
        maxChars: values["max-chars"],
      })),
      signals,
    };
  if (command === "label") return packets(data, dir);
  if (command === "freeze") return freeze(data, dir);
  return score(data, dir, saved!, {
    scene: values["scene-threshold"],
    item: values["item-threshold"],
    items: values["item-thresholds"],
    union: values.union,
    gate: values["scene-gate"],
    signals: values.signals,
  });
}

if (positionals.length) {
  try {
    process.stdout.write(JSON.stringify(await recall(positionals[0]!)) + "\n");
  } catch (error) {
    // SQLite, decode and API errors can include the full path, connection or record.
    const message =
      error instanceof Error && error.constructor === Error && !("code" in error)
        ? error.message
        : "Check private inputs, flags and output names. Existing files are never overwritten.";
    process.stderr.write(message + "\n");
    process.exitCode = 1;
  }
} else {
  const fixtures = cases.filter((c) => !values.case || c.id === values.case);
  const samples = Number(values.samples ?? "3");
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
}
