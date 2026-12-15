import * as Schema from "effect/Schema";

import { IsoDateTime, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const VIBEBOSS_DEMO_SLOTS = [1, 2, 3] as const;
const DemoSlot = Schema.Literals(VIBEBOSS_DEMO_SLOTS);
export type DemoSlot = typeof DemoSlot.Type;

export const demoFolderPath = (threadId: string) =>
  `.vibeboss/demo/${threadId.replace(/[^A-Za-z0-9_-]/g, "_")}`;

export const demoStatusPath = (threadId: string, slot: number) =>
  `${demoFolderPath(threadId)}/${slot}/status.json`;
export const demoPagePath = (threadId: string, slot: number) =>
  `${demoFolderPath(threadId)}/${slot}/index.html`;

export const demoVersionPagePath = (threadId: string, versionId: string) =>
  `${demoFolderPath(threadId)}/versions/${versionId}/files/index.html`;

export const VibeBossDemoFileStatus = Schema.Struct({
  agent: Schema.String,
  reservedFor: Schema.optionalKey(Schema.String),
  taskId: Schema.optionalKey(Schema.String),
  roundId: Schema.optionalKey(Schema.String),
  revision: Schema.optionalKey(Schema.String),
  failed: Schema.optionalKey(Schema.Boolean),
  progress: Schema.Number,
  waiting: Schema.optionalKey(Schema.Boolean),
  title: Schema.optionalKey(Schema.String),
});
export type VibeBossDemoFileStatus = typeof VibeBossDemoFileStatus.Type;

const DemoAgentKind = Schema.Literals(["claude", "codex", "antigravity", "other"]);
const DemoStatus = Schema.Struct({
  agent: Schema.String,
  agentKind: DemoAgentKind,
  progress: Schema.Number,
  waiting: Schema.Boolean,
  failed: Schema.Boolean,
  title: Schema.NullOr(Schema.String),
  version: Schema.String,
});
export type DemoStatus = typeof DemoStatus.Type;

const Revision = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
export const DemoVersionId = Schema.String.check(Schema.isUUID());
const Position = Schema.NullOr(DemoVersionId);
export const DemoLayout = Schema.Tuple([Position, Position, Position]);
export type DemoLayout = typeof DemoLayout.Type;
export const VibeBossDemoVersion = Schema.Struct({
  id: DemoVersionId,
  authorId: Schema.NullOr(Schema.String),
  agent: Schema.String,
  agentKind: DemoAgentKind,
  title: Schema.NullOr(Schema.String),
  seq: Schema.Int.check(Schema.isGreaterThan(0)),
  submittedAt: IsoDateTime,
});
export type VibeBossDemoVersion = typeof VibeBossDemoVersion.Type;

const SlotStatus = Schema.Struct({
  slot: DemoSlot,
  status: DemoStatus,
  versionId: Schema.optionalKey(Position),
  authorId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  seq: Schema.optionalKey(Schema.Int),
});
export type SlotStatus = typeof SlotStatus.Type;

export const VibeBossDemoSubscribeInput = Schema.Struct({
  cwd: TrimmedNonEmptyString,
  threadId: ThreadId,
});
export type VibeBossDemoSubscribeInput = typeof VibeBossDemoSubscribeInput.Type;

export const VibeBossDemoSnapshot = Schema.Struct({
  // Older servers only stream slots.
  layoutRevision: Schema.optionalKey(Revision),
  libraryRevision: Schema.optionalKey(Revision),
  versionCount: Schema.optionalKey(Revision),
  slots: Schema.Array(SlotStatus).check(Schema.isMaxLength(VIBEBOSS_DEMO_SLOTS.length)),
});
export type VibeBossDemoSnapshot = typeof VibeBossDemoSnapshot.Type;

export const VibeBossDemoVersionsInput = Schema.Struct({
  threadId: ThreadId,
  // Part of the query cache key, never a filter on the server.
  libraryRevision: Revision,
});
export const VibeBossDemoVersionsResult = Schema.Struct({
  libraryRevision: Revision,
  versions: Schema.Array(VibeBossDemoVersion),
});

export const VibeBossDemoArrangeInput = Schema.Struct({
  threadId: ThreadId,
  expectedLayoutRevision: Revision,
  slots: DemoLayout,
});
export type VibeBossDemoArrangeInput = typeof VibeBossDemoArrangeInput.Type;
export const VibeBossDemoArrangeResult = Schema.Struct({
  status: Schema.Literals(["applied", "conflict"]),
  snapshot: VibeBossDemoSnapshot,
});

const AGENT_KINDS = new Map<string, typeof DemoAgentKind.Type>([
  ["claude", "claude"],
  ["claudeagent", "claude"],
  ["codex", "codex"],
  ["antigravity", "antigravity"],
  ["agy", "antigravity"],
]);

export const demoAgentKind = (agent: string) =>
  AGENT_KINDS.get(agent.trim().toLowerCase()) ?? "other";

const normalizedProgress = (progress: number) =>
  Number.isFinite(progress) ? Math.min(100, Math.max(0, Math.round(progress))) : 0;

export const isDemoReady = (status: {
  readonly progress: number;
  readonly waiting?: boolean;
  readonly failed?: boolean;
}) => !status.waiting && !status.failed && normalizedProgress(status.progress) >= 100;

/** Accepts older hand-written files that omit progress or other status fields. */
export function parseDemoStatus(contents: string, version = contents.trim()): DemoStatus | null {
  let value: unknown;
  try {
    value = JSON.parse(contents);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const agent = typeof record.agent === "string" ? record.agent.trim() : "";
  return {
    agent,
    agentKind: demoAgentKind(agent),
    progress: normalizedProgress(typeof record.progress === "number" ? record.progress : 0),
    waiting: record.waiting === true,
    failed: record.failed === true,
    title: typeof record.title === "string" ? record.title.trim() || null : null,
    version,
  };
}

export const sameDemoSlots = (left: readonly SlotStatus[], right: readonly SlotStatus[]) =>
  left.length === right.length &&
  left.every((entry, index) => {
    const other = right[index];
    return entry.slot === other?.slot && entry.status.version === other.status.version;
  });

export const sameDemoSnapshot = (left: VibeBossDemoSnapshot, right: VibeBossDemoSnapshot) =>
  left.layoutRevision === right.layoutRevision &&
  left.libraryRevision === right.libraryRevision &&
  left.versionCount === right.versionCount &&
  sameDemoSlots(left.slots, right.slots);
