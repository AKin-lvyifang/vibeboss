// oxlint-disable effecttsgo/node-builtin-import -- standalone eval writes only its requested report.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { ServerSettings, TASTE_SCENES, type TasteScene } from "@t3tools/contracts";
import * as SecretResolver from "../../packages/secret-provider-core/src/server/SecretResolver.ts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { judge } from "../../apps/server/src/vibeboss/JudgeModel.ts";
import { recallQuestions } from "../../apps/server/src/vibeboss/TastePrompts.ts";
import { SCENE_THRESHOLD } from "../../apps/server/src/vibeboss/TasteRecall.ts";

// Tasks use synthetic examples of adjacent output types and of requests with no deliverable.
const tasks: ReadonlyArray<{ id: string; task: string; expected: TasteScene[] }> = [
  { id: "button", task: "重写付款按钮标签和错误提示。", expected: ["uiCopy"] },
  { id: "chat", task: "以后回复我时少用客套话。", expected: [] },
  { id: "diagram", task: "把审批流程重新画成竖向泳道图。", expected: ["diagram"] },
  { id: "chart", task: "把每月销售额画成折线图，并标出单位。", expected: ["table"] },
  { id: "commit", task: "为已经完成的改动写提交说明。", expected: ["code"] },
  { id: "delegate", task: "把写代码的任务派给开发同事。你只负责分工。", expected: [] },
  {
    id: "two-outputs",
    task: "画出架构图，再给项目组写一封介绍新架构的邮件。",
    expected: ["diagram", "message"],
  },
  { id: "reference", task: "数一下这个目录里有几个演示稿文件。", expected: [] },
];
const decodeSettings = Schema.decodeUnknownSync(ServerSettings);
const encodeState = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
export async function runJudgeCases(
  out: string,
  model: string,
  protocol: "systemone" | "openaiCompatible",
  samples: number,
) {
  const baseUrl = process.env.TASTE_JUDGE_URL;
  const apiKey = process.env.TASTE_JUDGE_KEY ?? "";
  const configured = Boolean(baseUrl && (protocol !== "systemone" || apiKey));
  const settings = configured
    ? decodeSettings({
        judgeModel:
          protocol === "systemone"
            ? { protocol, model, baseUrl, apiKey }
            : { protocol, model, generatorId: "eval" },
        textGenerators:
          protocol === "systemone"
            ? {}
            : { eval: { kind: "openaiCompatible", enabled: true, baseUrl, apiKey } },
      })
    : undefined;
  const questions = Object.fromEntries(
    recallQuestions(TASTE_SCENES, [
      { id: "lanes", title: "Vertical swimlanes", recallWhen: "Drawing a swimlane diagram" },
      { id: "labels", title: "Short action labels", recallWhen: "Writing button text" },
    ]),
  );
  const rows = [];
  for (const fixture of tasks) {
    for (let sample = 1; sample <= samples; sample++) {
      const response = settings
        ? await Effect.runPromise(
            Effect.gen(function* () {
              const deadline = (yield* DateTime.now).epochMilliseconds + 5000;
              return yield* judge(
                settings,
                encodeState({ recent: [], task: fixture.task }),
                questions,
                false,
                deadline,
              );
            }).pipe(Effect.provide(Layer.mock(SecretResolver.SecretResolver)({}))),
          )
        : { error: "unconfigured" };
      if (!("scores" in response)) {
        rows.push({ id: fixture.id, sample, status: "unavailable", error: response.error });
        break;
      }
      const selected = TASTE_SCENES.filter(
        (scene) => (response.scores[`scene:${scene}`] ?? 0) >= SCENE_THRESHOLD,
      );
      const passed =
        selected.length === fixture.expected.length &&
        fixture.expected.every((id) => selected.includes(id));
      rows.push({
        id: fixture.id,
        sample,
        status: passed ? "passed" : "failed",
        expected: fixture.expected,
        selected,
        scores: response.scores,
      });
    }
  }
  await NodeFSP.mkdir(out, { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(out, "results.json"),
    JSON.stringify({ model, protocol, threshold: SCENE_THRESHOLD, rows }, null, 2) + "\n",
  );
  for (const status of ["passed", "failed", "unavailable"])
    process.stdout.write(status + " " + rows.filter((r) => r.status === status).length + "\n");
  if (rows.some((r) => r.status !== "passed")) process.exitCode = 1;
}
