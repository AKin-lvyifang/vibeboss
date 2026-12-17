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
  entryVersions: Readonly<Record<string, number>>;
};

type Failure = NonNullable<(typeof JudgeTest.Type)["error"]>;

function outcome(error: Failure | undefined, httpStatus: number | undefined) {
  if (!error) return "success";
  if (error === "timeout" || error === "unconfigured") return error;
  if (httpStatus === 429) return "remote_429";
  if (httpStatus === 529) return "remote_529";
  if (httpStatus === 401 || httpStatus === 403 || error === "auth") return "auth";
  if (error === "busy") return "local_limit";
  if (error === "invalid" || (httpStatus !== undefined && httpStatus >= 200 && httpStatus < 300))
    return "format";
  return httpStatus === undefined ? "network" : "http_error";
}

// Observe only dispatch and status, including when a driver normalizes the HTTP error.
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
  return work.pipe(
    Effect.updateService(FetchHttpClient.Fetch, (send) => async (url, init) => {
      sent = true;
      const response = await send(url, init);
      httpStatus = response.status;
      return response;
    }),
    Effect.onExit((exit) =>
      Effect.gen(function* () {
        const status = Exit.isFailure(exit)
          ? "cancelled"
          : outcome("error" in exit.value ? exit.value.error : undefined, httpStatus);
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
