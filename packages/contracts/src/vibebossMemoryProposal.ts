import * as Schema from "effect/Schema";
import {
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { TasteFields } from "./vibebossTaste.ts";

const short = (limit: number) => TrimmedNonEmptyString.check(Schema.isMaxLength(limit));
const id = short(128);
const text = short(600);
const section = Schema.optionalKey(short(120));
const append = { text, section };
export const MemoryProposalOperation = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("file"), path: short(4096), ...append }),
  Schema.Struct({ kind: Schema.Literal("project_memory"), path: short(1024), ...append }),
  Schema.Struct({ kind: Schema.Literal("personal"), ...append }),
  Schema.Struct({ kind: Schema.Literal("pitfall"), ...TasteFields.fields }),
  Schema.Struct({ kind: Schema.Literal("lead_rules"), mode: Schema.Literal("append"), ...append }),
  Schema.Struct({
    kind: Schema.Literal("lead_rules"),
    mode: Schema.Literal("replace"),
    before: text,
    after: text,
    section,
  }),
]);
export type MemoryProposalOperation = typeof MemoryProposalOperation.Type;
export const MemoryPropose = Schema.Struct({
  clientRequestId: Schema.optionalKey(id),
  source: Schema.optionalKey(short(60)),
  items: Schema.Array(MemoryProposalOperation).check(Schema.isMinLength(1), Schema.isMaxLength(10)),
});
export const MemoryProposePending = Schema.Struct({
  status: Schema.Literal("pending"),
  proposalId: id,
  items: Schema.Array(Schema.Struct({ itemId: id })),
});
export const MemoryProposalDestination = Schema.Struct({
  kind: Schema.Literals(["file", "project_memory", "personal", "pitfall", "lead_rules"]),
  label: Schema.String,
  section,
  scope: Schema.Literals(["global", "project"]),
  projectId: Schema.optionalKey(ProjectId),
});
export const MemoryProposalAction = Schema.Literals(["accept", "decline", "undo", "redo"]);
export const MemoryProposalError = Schema.Struct({
  code: Schema.Literals(["conflict", "unavailable", "invalid_action", "write_failed"]),
  detail: Schema.String,
});
export const MemoryProposalItem = Schema.Struct({
  itemId: id,
  revision: NonNegativeInt,
  text,
  /** If true, request this item's preview for the complete text. Missing on older cards. */
  textTruncated: Schema.optionalKey(Schema.Boolean),
  /** Time of the current successful write. Absent once undone and on legacy cards. */
  savedAt: Schema.optionalKey(IsoDateTime),
  changeKind: Schema.Literals(["append", "replace", "edit", "remove", "restore", "add"]),
  destination: MemoryProposalDestination,
  state: Schema.Literals(["pending", "saved", "declined", "undone"]),
  allowedActions: Schema.Array(MemoryProposalAction),
  error: Schema.optionalKey(MemoryProposalError),
  syncState: Schema.optionalKey(Schema.Literals(["synced", "pending"])),
  externalFiles: Schema.optionalKey(Schema.Array(Schema.String)),
  tasteResult: Schema.optionalKey(
    Schema.Struct({
      kind: Schema.Literals(["new", "duplicate", "merge", "supersede"]),
      entryId: id,
      title: short(60),
    }),
  ),
  viewTarget: Schema.optionalKey(Schema.Struct({ id: Schema.String })),
});
export type MemoryProposalItem = typeof MemoryProposalItem.Type;
export const MemoryProposal = Schema.Struct({
  proposalId: id,
  threadId: ThreadId,
  source: Schema.String,
  note: Schema.optionalKey(short(60)),
  origin: Schema.Literals(["manual", "auto"]),
  revision: NonNegativeInt,
  items: Schema.Array(MemoryProposalItem),
});
export type MemoryProposal = typeof MemoryProposal.Type;
export const MemoryProposalThread = Schema.Struct({ threadId: ThreadId });
export const MemoryProposalRef = Schema.Struct({ threadId: ThreadId, proposalId: id, itemId: id });
export const MemoryProposalMutation = Schema.Struct({
  ...MemoryProposalRef.fields,
  expectedItemRevision: NonNegativeInt,
  clientRequestId: id,
});
export const MemoryProposalResolve = Schema.Struct({
  ...MemoryProposalMutation.fields,
  decision: Schema.Literals(["accept", "decline"]),
});
export const MemoryProposalResolveAll = Schema.Struct({
  threadId: ThreadId,
  proposalId: id,
  expectedProposalRevision: NonNegativeInt,
  clientRequestId: id,
});
export const MemoryProposalPreview = Schema.Struct({
  itemRevision: NonNegativeInt,
  /** Complete item text, reconstructed from the operation. Absent on older servers. */
  fullText: Schema.optionalKey(Schema.String),
  savedAt: Schema.optionalKey(IsoDateTime),
  destination: MemoryProposalDestination,
  displayPath: Schema.optionalKey(Schema.String),
  context: Schema.String,
  changes: Schema.Struct({ before: Schema.String, after: Schema.String }),
  memberChanges: Schema.optionalKey(Schema.Struct({ before: Schema.String, after: Schema.String })),
  viewTarget: Schema.optionalKey(Schema.Struct({ id: Schema.String })),
  error: Schema.optionalKey(MemoryProposalError),
});
export const MemoryProposalResult = Schema.Struct({
  proposal: MemoryProposal,
  results: Schema.Array(
    Schema.Struct({
      itemId: id,
      ok: Schema.Boolean,
      error: Schema.optionalKey(MemoryProposalError),
    }),
  ),
});
export const MEMORY_PROPOSAL_METHODS = {
  vibebossMemoryProposalListForThread: "vibeboss.memoryProposal.listForThread",
  vibebossMemoryProposalPreview: "vibeboss.memoryProposal.preview",
  vibebossMemoryProposalResolve: "vibeboss.memoryProposal.resolve",
  vibebossMemoryProposalResolveAll: "vibeboss.memoryProposal.resolveAll",
  vibebossMemoryProposalUndo: "vibeboss.memoryProposal.undo",
  vibebossMemoryProposalRedo: "vibeboss.memoryProposal.redo",
} as const;
