import * as Schema from "effect/Schema";

import { ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const VIBEBOSS_DEMO_SLOTS = [1, 2, 3] as const;
const DemoSlot = Schema.Literals(VIBEBOSS_DEMO_SLOTS);
export type DemoSlot = typeof DemoSlot.Type;

export const demoFolderPath = (threadId: string) =>
  `.vibeboss/demo/${threadId.replace(/[^A-Za-z0-9_-]/g, "_")}`;

export const demoStatusPath = (threadId: string, slot: number) =>
  `${demoFolderPath(threadId)}/${slot}/status.json`;
export const demoPagePath = (threadId: string, slot: number) =>
  `${demoFolderPath(threadId)}/${slot}/index.html`;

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

const SlotStatus = Schema.Struct({ slot: DemoSlot, status: DemoStatus });
export type SlotStatus = typeof SlotStatus.Type;

export const VibeBossDemoSubscribeInput = Schema.Struct({
  cwd: TrimmedNonEmptyString,
  threadId: ThreadId,
});
export type VibeBossDemoSubscribeInput = typeof VibeBossDemoSubscribeInput.Type;

export const VibeBossDemoSnapshot = Schema.Struct({
  slots: Schema.Array(SlotStatus).check(Schema.isMaxLength(VIBEBOSS_DEMO_SLOTS.length)),
});
export type VibeBossDemoSnapshot = typeof VibeBossDemoSnapshot.Type;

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
