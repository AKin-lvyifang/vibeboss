// oxlint-disable effecttsgo/global-date-in-effect -- record the wall-clock time of the local CLI invocation.
import { VibeBossError } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as ServerConfig from "../../config.ts";
import * as LarkAgent from "./LarkAgent.ts";
import { type FactMessage, fittingCount, formatMessages } from "./TodayLogic.ts";

export const PROMPT_LIMIT = 240_000;
// Keep every step of a background run on the CLI that passed its sign-in check.
export const RunBinary = Context.Reference<string | undefined>("VibeBossToday/RunBinary", {
  defaultValue: () => undefined,
});
const MESSAGE_TARGET = 150_000;
export interface RunModel {
  id: string | null;
  readonly onRejected: (
    id: string,
  ) => Effect.Effect<
    void,
    VibeBossError,
    ServerConfig.ServerConfig | FileSystem.FileSystem | Path.Path
  >;
}
const encodeDiagnostic = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const timeout = {
  groups: "判断群范围超时",
  fetch: "读取飞书超时",
  judge: "整理待办超时",
  evidence: "判断完成依据超时",
  pick: "挑选飞书消息超时",
  write: "写报告超时",
};

export const ask = Effect.fn("TodayDoubao.ask")(function* (
  dir: string,
  stage: keyof typeof timeout,
  prompt: string,
  step?: number,
  model?: RunModel,
) {
  if (prompt.length > PROMPT_LIMIT) {
    return { text: "", tooLong: true, error: "完整提示词超过 24 万字" };
  }
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const binary = (yield* RunBinary) ?? (yield* LarkAgent.resolveBinary());
  const run = (model: ReadonlyArray<string>) =>
    Effect.promise(() =>
      LarkAgent.run(["-C", dir, ...model, "-p", "-", "--output-format", "json"], {
        binary,
        cwd: dir,
        input: prompt,
        timeoutMs: 8 * 60_000,
      }),
    );
  let modelId: string | null = model?.id ?? "9";
  let result = yield* run(["--model", modelId]);
  let parsed = LarkAgent.parseRun(result, timeout[stage]);
  if (parsed.modelRejected && model?.id) {
    const rejected = model.id;
    model.id = null;
    yield* model.onRejected(rejected);
    modelId = "9";
    result = yield* run(["--model", modelId]);
    parsed = LarkAgent.parseRun(result, timeout[stage]);
  }
  if (parsed.modelRejected && modelId === "9") {
    modelId = null;
    result = yield* run([]);
    parsed = LarkAgent.parseRun(result, timeout[stage]);
  }
  yield* fs
    .writeFileString(
      path.join(dir, "last-run.json"),
      encodeDiagnostic({
        at: new Date().toISOString(),
        stage,
        step,
        modelId,
        promptChars: prompt.length,
        code: result.code,
        timedOut: result.timedOut,
        stdoutTail: result.stdout.slice(-4000),
        stderrTail: result.stderr.slice(-4000),
      }),
    )
    .pipe(Effect.ignore);
  return parsed;
});

export const askBatch = Effect.fn("TodayDoubao.askBatch")(function* (input: {
  dir: string;
  stage: "judge" | "pick";
  step: number;
  messages: readonly FactMessage[];
  next: number;
  prompt: (batch: readonly FactMessage[]) => string;
  limit?: number;
  model?: RunModel | undefined;
}) {
  const limit = Math.min(input.limit ?? PROMPT_LIMIT, PROMPT_LIMIT);
  if (input.prompt([]).length > limit)
    return yield* new VibeBossError({
      detail: "去掉飞书消息后，目标、待办等内容仍超过单次整理上限",
    });
  const slice = (n: number) => input.messages.slice(input.next, input.next + n);
  const target = Math.min(MESSAGE_TARGET, limit);
  let count = fittingCount(
    input.messages.length - input.next,
    (n) => formatMessages(slice(n), input.stage === "judge" ? 600 : 400).length <= target,
  );
  if (count === 0)
    return yield* new VibeBossError({ detail: "一条飞书消息单独排版后仍超过本批上限" });
  while (true) {
    const batch = slice(count);
    const prompt = input.prompt(batch);
    if (prompt.length <= limit) {
      const result = yield* ask(input.dir, input.stage, prompt, input.step, input.model);
      if (result.error === null) return { text: result.text, batch };
      if (!result.tooLong || count === 1) return yield* new VibeBossError({ detail: result.error });
    } else if (count === 1)
      return yield* new VibeBossError({ detail: "目标、已有待办和单条消息合计超过单次整理上限" });
    count = Math.ceil(count / 2);
  }
});
