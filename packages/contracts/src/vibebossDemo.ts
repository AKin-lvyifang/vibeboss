import * as Schema from "effect/Schema";

import {
  EnvironmentId,
  IsoDateTime,
  PositiveInt,
  ThreadId,
  TrimmedNonEmptyString,
  TrimmedString,
} from "./baseSchemas.ts";
import { ChatImageAttachment } from "./chatAttachment.ts";
import { TaskCardId } from "./vibebossTaskCards.ts";

export const VIBEBOSS_DEMO_SLOTS = [1, 2, 3] as const;
export const VIBEBOSS_DEMO_EXTRA_SLOTS = [4, 5, 6, 7, 8, 9, 10] as const;
export const VIBEBOSS_DEMO_ALL_SLOTS = [
  ...VIBEBOSS_DEMO_SLOTS,
  ...VIBEBOSS_DEMO_EXTRA_SLOTS,
] as const;
export const DemoSlot = Schema.Literals(VIBEBOSS_DEMO_ALL_SLOTS);
export type DemoSlot = typeof DemoSlot.Type;

export const demoFolderPath = (threadId: string) =>
  `.vibeboss/demo/${threadId.replace(/[^A-Za-z0-9_-]/g, "_")}`;

export const demoStatusPath = (threadId: string, slot: number) =>
  `${demoFolderPath(threadId)}/${slot}/status.json`;
export const demoPagePath = (threadId: string, slot: number) =>
  `${demoFolderPath(threadId)}/${slot}/index.html`;

export const demoVersionPagePath = (threadId: string, versionId: string) =>
  `${demoFolderPath(threadId)}/versions/${versionId}/files/index.html`;

export const demoVersionThumbnailPath = (
  threadId: string,
  versionId: string,
  theme: "light" | "dark" = "light",
) =>
  `${demoFolderPath(threadId)}/versions/${versionId}/${theme === "dark" ? "thumb-dark.png" : "thumb.png"}`;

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
export const DemoExtraLayout = Schema.Array(Position).check(
  Schema.isMaxLength(VIBEBOSS_DEMO_EXTRA_SLOTS.length),
);
export const DemoExternalSlot = Schema.Struct({
  slot: DemoSlot,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  versionId: DemoVersionId,
});
export type DemoExternalSlot = typeof DemoExternalSlot.Type;
export const DemoExternalSlots = Schema.Array(DemoExternalSlot).check(
  Schema.isMaxLength(VIBEBOSS_DEMO_ALL_SLOTS.length),
);

const versionDetails = {
  draftNumber: Schema.optionalKey(PositiveInt),
  mobile: Schema.optionalKey(Schema.Boolean),
  thumbnail: Schema.optionalKey(Schema.Literals(["pending", "ready", "failed"])),
  thumbnailPath: Schema.optionalKey(TrimmedNonEmptyString),
  darkThumbnailPath: Schema.optionalKey(TrimmedNonEmptyString),
  taskCardId: Schema.optionalKey(TaskCardId),
};

export const VibeBossDemoVersion = Schema.Struct({
  id: DemoVersionId,
  authorId: Schema.NullOr(Schema.String),
  agent: Schema.String,
  agentKind: DemoAgentKind,
  title: Schema.NullOr(Schema.String),
  seq: Schema.Int.check(Schema.isGreaterThan(0)),
  submittedAt: IsoDateTime,
  ...versionDetails,
});
export type VibeBossDemoVersion = typeof VibeBossDemoVersion.Type;

const slotFields = {
  ...versionDetails,
  status: DemoStatus,
  versionId: Schema.optionalKey(Position),
  authorId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  seq: Schema.optionalKey(Schema.Int),
};
const FirstSlot = Schema.Struct({ slot: Schema.Literals(VIBEBOSS_DEMO_SLOTS), ...slotFields });
const ExtraSlot = Schema.Struct({
  slot: Schema.Literals(VIBEBOSS_DEMO_EXTRA_SLOTS),
  ...slotFields,
});
export type SlotStatus = typeof FirstSlot.Type | typeof ExtraSlot.Type;

const request = {
  versionId: DemoVersionId,
  requestId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
};
const note = TrimmedString.check(Schema.isMaxLength(6000));
export const VibeBossDemoAdoptInput = Schema.Struct({
  threadId: ThreadId,
  ...request,
  text: Schema.optionalKey(note),
  // An external display can differ from the position in the source panel.
  slot: Schema.optionalKey(DemoSlot),
});
export type VibeBossDemoAdoptInput = typeof VibeBossDemoAdoptInput.Type;
export const DemoAdoption = Schema.Struct({
  ...request,
  slot: DemoSlot,
  text: note,
  adoptedAt: IsoDateTime,
  rejectedVersionIds: Schema.Array(DemoVersionId),
  taskCardId: Schema.optionalKey(TaskCardId),
});
export type DemoAdoption = typeof DemoAdoption.Type;
const percent = Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 100 }));
const coordinate = Schema.Finite;
const DemoScroll = Schema.Struct({ x: coordinate, y: coordinate });
/** The element a note is about, as the page itself described it. */
export const DemoNoteTarget = Schema.Struct({
  tag: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  /** What it says on screen; empty for a picture or a bare box. */
  text: TrimmedString.check(Schema.isMaxLength(80)),
  selector: TrimmedNonEmptyString.check(Schema.isMaxLength(500)),
  /** Where in the element the note points, from 0 to 1. */
  offset: Schema.Struct({
    x: Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 1 })),
    y: Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 1 })),
  }),
  /** How far the page was scrolled, and the scrolling area the element is in, if any. */
  scroll: DemoScroll,
  areaScroll: Schema.optionalKey(DemoScroll),
});
export type DemoNoteTarget = typeof DemoNoteTarget.Type;
const annotation = {
  ...request,
  slot: DemoSlot,
  points: Schema.Array(
    Schema.Struct({
      x: percent,
      y: percent,
      text: TrimmedNonEmptyString.check(Schema.isMaxLength(2000)),
      target: Schema.optionalKey(DemoNoteTarget),
    }),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(50)),
};
export const VibeBossDemoAnnotateInput = Schema.Struct({
  threadId: ThreadId,
  ...annotation,
  screenshot: Schema.optionalKey(ChatImageAttachment),
});
export type VibeBossDemoAnnotateInput = typeof VibeBossDemoAnnotateInput.Type;
export const DemoAnnotation = Schema.Struct({
  ...annotation,
  createdAt: IsoDateTime,
  count: PositiveInt,
});
export type DemoAnnotation = typeof DemoAnnotation.Type;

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
  slots: Schema.Array(FirstSlot).check(Schema.isMaxLength(VIBEBOSS_DEMO_SLOTS.length)),
  slotCount: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 3, maximum: 10 }))),
  extraSlots: Schema.optionalKey(
    Schema.Array(ExtraSlot).check(Schema.isMaxLength(VIBEBOSS_DEMO_EXTRA_SLOTS.length)),
  ),
  externalSlots: Schema.optionalKey(DemoExternalSlots),
  metadataRevision: Schema.optionalKey(Revision),
  adoptions: Schema.optionalKey(Schema.Array(DemoAdoption)),
  annotations: Schema.optionalKey(Schema.Array(DemoAnnotation)),
});
export type VibeBossDemoSnapshot = typeof VibeBossDemoSnapshot.Type;

export const VibeBossDemoVersionsInput = Schema.Struct({
  threadId: ThreadId,
  // Part of the query cache key, never a filter on the server.
  libraryRevision: Revision,
  metadataRevision: Schema.optionalKey(Revision),
});
export const VibeBossDemoVersionsResult = Schema.Struct({
  libraryRevision: Revision,
  versions: Schema.Array(VibeBossDemoVersion),
});

export const VibeBossDemoArrangeInput = Schema.Struct({
  threadId: ThreadId,
  expectedLayoutRevision: Revision,
  slots: DemoLayout,
  // Each additional position (including trailing blanks) counts. Omission preserves old-client layouts.
  extraSlots: Schema.optionalKey(DemoExtraLayout),
  externalSlots: Schema.optionalKey(DemoExternalSlots),
  removedSlot: Schema.optionalKey(DemoSlot),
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
  left.slotCount === right.slotCount &&
  left.metadataRevision === right.metadataRevision &&
  sameDemoSlots(left.slots, right.slots) &&
  sameDemoSlots(left.extraSlots ?? [], right.extraSlots ?? []);
