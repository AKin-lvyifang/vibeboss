import { RulesHistoryEntry, RulesRestorePreview } from "./vibebossHistory.ts";
import * as Schema from "effect/Schema";
import {
  CommandId,
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
  TrimmedString,
} from "./baseSchemas.ts";

const short = (limit: number) => TrimmedNonEmptyString.check(Schema.isMaxLength(limit));
export const TASTE_SCENES = [
  "ui",
  "uiCopy",
  "doc",
  "diagram",
  "table",
  "slides",
  "message",
  "video",
  "image",
  "code",
] as const;
export const TasteScene = Schema.Literals(TASTE_SCENES);
export type TasteScene = typeof TasteScene.Type;
export const isTasteScene = Schema.is(TasteScene);
export const TasteFields = Schema.Struct({
  scene: TasteScene,
  title: short(60),
  avoid: short(400),
  want: short(400),
  recallWhen: short(240),
  // An older client can omit this on update. Send an empty string to clear it.
  exception: Schema.optionalKey(TrimmedString.check(Schema.isMaxLength(400))),
});
export const TasteSource = Schema.Struct({
  quote: short(300),
  threadId: ThreadId,
  threadTitle: Schema.String,
  at: Schema.String,
});
export const TasteWeek = Schema.Struct({
  week: Schema.String,
  tasks: NonNegativeInt,
  injections: NonNegativeInt,
  corrections: NonNegativeInt,
});
export const TasteEntry = Schema.Struct({
  ...TasteFields.fields,
  scene: Schema.NullOr(TasteScene),
  id: Schema.String,
  version: NonNegativeInt,
  supersededBy: Schema.optionalKey(short(128)),
  status: Schema.Literals(["watch", "ok", "rewriting"]),
  selectionProblem: Schema.Boolean,
  scriptable: Schema.NullOr(Schema.String),
  revisions: NonNegativeInt,
  author: Schema.Literals(["user", "model"]),
  editedByUser: Schema.Boolean,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  originThread: Schema.optionalKey(
    Schema.Struct({
      threadId: ThreadId,
      title: Schema.String,
      at: Schema.optionalKey(IsoDateTime),
    }),
  ),
  sources: Schema.Array(TasteSource),
  weeklyHits: Schema.Array(TasteWeek),
});
export type TasteEntry = typeof TasteEntry.Type;
export const TasteFilter = Schema.Literals(["active", "superseded", "all"]);
export const TasteDetailRequest = Schema.Struct({ id: short(128) });
const TasteRef = Schema.Struct({ id: short(128), title: short(60), version: NonNegativeInt });
export const TasteDetail = Schema.Struct({
  entry: TasteEntry,
  replacement: Schema.NullOr(TasteRef),
  replaces: Schema.Array(TasteRef),
  relations: Schema.Array(
    Schema.Struct({
      ...TasteRef.fields,
      origin: Schema.Literals(["manual", "automatic"]),
      reason: Schema.String,
    }),
  ),
  restoreId: Schema.NullOr(short(128)),
});
export const TasteSetRelation = Schema.Struct({
  id: short(128),
  expectedVersion: NonNegativeInt,
  relatedId: short(128),
  expectedRelatedVersion: NonNegativeInt,
  connected: Schema.Boolean,
  reason: Schema.optionalKey(short(240)),
});
export const TasteRestore = Schema.Struct({
  id: short(128),
  expectedVersion: NonNegativeInt,
  restoreId: short(128),
  clientRequestId: short(128),
});
export const TasteList = Schema.Struct({
  enabled: Schema.Boolean,
  entries: Schema.Array(TasteEntry),
  scenes: Schema.Array(Schema.String),
});
export const TasteUpdate = Schema.Struct({
  id: short(128),
  expectedVersion: NonNegativeInt,
  fields: TasteFields,
});
export const TasteRemove = Schema.Struct({ id: short(128), expectedVersion: NonNegativeInt });
export const TasteRuns = Schema.Union([
  Schema.Struct({
    threadId: ThreadId,
    runIds: Schema.Array(RunId).check(Schema.isMaxLength(200)),
  }),
  Schema.Struct({ threadIds: Schema.Array(ThreadId).check(Schema.isMaxLength(200)) }),
]);
export const TasteInjections = Schema.Struct({
  runs: Schema.Array(
    Schema.Struct({
      threadId: ThreadId,
      runId: RunId,
      latencyMs: NonNegativeInt,
      entries: Schema.Array(
        Schema.Struct({ id: Schema.String, title: Schema.NullOr(Schema.String) }),
      ),
    }),
  ),
});
export const JudgeTest = Schema.Struct({
  ok: Schema.Boolean,
  model: Schema.String,
  latencyMs: NonNegativeInt,
  error: Schema.optionalKey(
    Schema.Literals(["unconfigured", "timeout", "busy", "auth", "invalid", "unavailable"]),
  ),
});
export const GuideStart = Schema.Struct({
  requestId: CommandId,
  projectId: Schema.optionalKey(ProjectId),
});
export const GuideStarted = Schema.Struct({ threadId: ThreadId });
export const RulesDraftConfirm = Schema.Struct({
  threadId: ThreadId,
  draftId: Schema.String.check(Schema.isUUID(4)),
});
export const RulesHistory = Schema.Struct({
  entries: Schema.optionalKey(Schema.Array(RulesHistoryEntry)),
  restorePreview: Schema.optionalKey(RulesRestorePreview),
  version: Schema.String,
  versions: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      at: Schema.String,
      append: Schema.optionalKey(Schema.Struct({ threadId: Schema.String, text: Schema.String })),
    }),
  ),
});
export const RulesRestore = Schema.Struct({ versionId: short(128), expectedVersion: short(128) });
export const RulesSaved = Schema.Struct({
  version: Schema.String,
  pendingFiles: Schema.Array(Schema.String),
  externalFiles: Schema.optionalKey(Schema.Array(Schema.String)),
});
const workflowNode = {
  id: short(100),
  lane: Schema.optionalKey(short(100)),
  memberId: Schema.optionalKey(short(128)),
  note: Schema.optionalKey(short(400)),
};
export const WorkflowGraph = Schema.Struct({
  lanes: Schema.Array(Schema.Struct({ id: short(100), title: short(120) })).check(
    Schema.isMaxLength(30),
  ),
  nodes: Schema.Array(
    Schema.Union([
      Schema.Struct({
        ...workflowNode,
        kind: Schema.Literals(["user", "lead", "member", "gate"]),
        title: short(120),
      }),
      Schema.Struct({
        ...workflowNode,
        kind: Schema.Literal("memory"),
        title: Schema.optionalKey(short(120)),
      }),
    ]),
  ).check(Schema.isMaxLength(30)),
  edges: Schema.Array(
    Schema.Struct({
      from: short(100),
      to: short(100),
      kind: Schema.optionalKey(Schema.Literal("memory")),
      label: Schema.optionalKey(short(12)),
    }),
  ).check(Schema.isMaxLength(90)),
});
export const RulesWorkflow = Schema.Struct({
  graph: Schema.NullOr(WorkflowGraph),
  generating: Schema.Boolean,
  /** Saved rules are waiting for the quiet period before they are drawn. */
  scheduled: Schema.Boolean,
  /** The last draw failed; the chart shown is from before it. */
  failed: Schema.Boolean,
  generatedAt: Schema.NullOr(Schema.String),
  stale: Schema.Boolean,
});
