import { TrimmedNonEmptyString, type RunId, type ProjectId } from "@t3tools/contracts/baseSchemas";
import { TaskCardKind, TaskCardSize } from "@t3tools/contracts/vibebossTaskCards";
import { superAgentThreadId, superAgentProjectId } from "@t3tools/contracts/vibebossSuperAgent";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as CardTools from "../taskCards/TaskCardTools.ts";
import { hashOf } from "../ProjectMemory.ts";

const line = TrimmedNonEmptyString.check(Schema.isMaxLength(300));
const decode = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      project: Schema.String,
      title: line,
      description: TrimmedNonEmptyString.check(Schema.isMaxLength(6000)),
      kind: TaskCardKind,
      size: TaskCardSize,
      idea: Schema.Boolean,
    }),
  ),
);
export const fallback = Effect.fn("SuperAgent.fallback")(function* (
  open: ReturnType<typeof CardTools.make>["open"],
  projects: readonly { id: ProjectId; title: string }[],

  missing: boolean,
  message: { id: string; text: string; runId?: RunId | null },
) {
  if (!missing) return;
  const body = /(?:^|\n)```taskcard[ \t]*\r?\n([^`]+?)\r?\n```\s*$/u.exec(message.text)?.[1];
  if (!body) return;
  const input = decode(body);
  if (input._tag === "None") return;
  const { project, title, description, kind, size, idea } = input.value;
  const matches = projects.filter((p) => p.id === project || p.title === project);
  if (project && matches.length !== 1) return;
  return yield* open(
    {
      threadId: superAgentThreadId,
      projectId: superAgentProjectId,
      title: "Super Agent",
      role: "super",
      ...(message.runId ? { runId: message.runId } : {}),
    },
    {
      ...(matches[0] ? { project: matches[0].id } : {}),
      title,
      description,
      kind,
      size,
      idea,
      clientRequestId: "fallback:" + hashOf(message.id),
      // It has no tools to look at similar cards with, so the card would be lost without a word.
      notSameAs: [],
    },
  );
});
