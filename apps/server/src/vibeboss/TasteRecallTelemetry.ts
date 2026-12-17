// oxlint-disable effecttsgo/node-builtin-import -- inspect fetch stream failures without reading the body.
import * as NodeStream from "node:stream";
import type { TurnContext } from "./TasteContext.ts";
import type { JudgeTest, ServerSettings } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { FetchHttpClient } from "effect/http";

export type SelectionMeta = {
  strategy: "keyword" | "judge";
  status: "selected" | "empty" | "failed" | "timeout";
  validJudgments: number;
  keywordHits: number;
  selectedCount: number;
  noteChars: number;
  target?: TurnContext["target"];
  design?: import("./TasteDesign.ts").Plan;
  sources?: Readonly<Record<string, readonly string[]>>;
  present?: readonly string[];
  overBudget?: readonly string[];
  outcomes?: Readonly<Record<string, readonly string[]>>;
  entryVersions: Readonly<Record<string, number>>;
};

type Failure = NonNullable<(typeof JudgeTest.Type)["error"]>;

// Node supports Web Streams here, but @types/node only declares Node streams.
const isErrored = NodeStream.isErrored as (stream: NodeStream.Readable | ReadableStream) => boolean;

function outcome(
  error: Failure | undefined,
  httpStatus: number | undefined,
  body: Response["body"],
) {
  if (!error) return "success";
  if (error === "timeout" || error === "unconfigured") return error;
  if (httpStatus === 429) return "remote_429";
  if (httpStatus === 529) return "remote_529";
  if (httpStatus === 401 || httpStatus === 403 || error === "auth") return "auth";
  if (error === "busy") return "local_limit";
  if (body && isErrored(body)) return "network";
  if (error === "invalid" || (httpStatus !== undefined && httpStatus >= 200 && httpStatus < 300))
    return "format";
  return httpStatus === undefined ? "network" : "http_error";
}

// Both drivers normalize body errors. Check the stream state at exit without consuming it.
export function traceRequest<A extends { scores: unknown } | { error: Failure }, R>(
  work: Effect.Effect<A, never, R>,
  fields: {
    protocol: NonNullable<ServerSettings["judgeModel"]>["protocol"] | "none";
    purpose: "recall" | "screen" | "test";
    order: "forward" | "reverse";
    questionCount: number;
    inputChars: number;
    remainingMs: number;
  },
  started: number,
) {
  let sent = false;
  let httpStatus: number | undefined;
  let body: Response["body"] = null;
  return work.pipe(
    Effect.updateService(FetchHttpClient.Fetch, (send) => async (url, init) => {
      sent = true;
      const response = await send(url, init);
      httpStatus = response.status;
      if (response.ok) body = response.body;
      return response;
    }),
    Effect.onExit((exit) =>
      Effect.gen(function* () {
        const status = Exit.isFailure(exit)
          ? "cancelled"
          : outcome("error" in exit.value ? exit.value.error : undefined, httpStatus, body);
        yield* Effect.annotateCurrentSpan({
          ...fields,
          sent,
          status,
          elapsedMs: (yield* DateTime.now).epochMilliseconds - started,
        });
      }),
    ),
  );
}
