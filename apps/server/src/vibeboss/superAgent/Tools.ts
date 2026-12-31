import {
  TrimmedNonEmptyString,
  type EnvironmentId,
  type ProjectId,
} from "@t3tools/contracts/baseSchemas";
import {
  TaskCardKind,
  TaskCardSize,
  type TaskCardRecord,
} from "@t3tools/contracts/vibebossTaskCards";
import { superAgentThreadId } from "@t3tools/contracts/vibebossSuperAgent";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { Store } from "../taskCards/TaskCardStore.ts";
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
  store: Store,
  projects: readonly { id: ProjectId; title: string }[],
  environmentId: EnvironmentId,
  missing: boolean,
  message: { id: string; text: string },
) {
  if (!missing) return;
  const body = /(?:^|\n)```taskcard[ \t]*\r?\n([^`]+?)\r?\n```\s*$/u.exec(message.text)?.[1];
  if (!body) return;
  const input = decode(body);
  if (input._tag === "None") return;
  const { project, title, description, kind, size, idea } = input.value;
  const matches = projects.filter((p) => p.id === project || p.title === project);
  if (project && matches.length !== 1) return;
  const id = hashOf(message.id);
  const card = yield* store.create(
    {
      id,
      projectId: matches[0]?.id ?? null,
      projectTitle: matches[0]?.title ?? "",
      title,
      description,
      kind,
      size,
      origin: "superAgent",
      stage: idea ? "idea" : "draft",
    },
    "fallback:" + id,
  );
  return {
    recordId: "fallback:" + id,
    revision: 1,
    threadId: superAgentThreadId,
    body: {
      kind: "cards",
      cards: [{ environmentId, id: card.id, number: card.number, kind, size, title }],
    },
  } satisfies TaskCardRecord;
});
