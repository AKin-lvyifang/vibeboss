import * as Schema from "effect/Schema";
import { NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const HistoryId = TrimmedNonEmptyString.check(Schema.isMaxLength(128));
export const HistoryChanges = Schema.Struct({
  added: Schema.Array(Schema.String),
  removed: Schema.Array(Schema.String),
  addedCount: NonNegativeInt,
  removedCount: NonNegativeInt,
});

export const PersonalHistoryInput = Schema.Struct({
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 }))),
  previewEntryId: Schema.optionalKey(HistoryId),
});
export const PersonalRestoreInput = Schema.Struct({
  entryId: HistoryId,
  expectedRevision: HistoryId,
});
export const PersonalRestoreResult = Schema.Struct({
  revision: Schema.String,
  pendingFiles: Schema.Array(Schema.String),
  externalFiles: Schema.optionalKey(Schema.Array(Schema.String)),
});

export const RulesHistoryInput = Schema.Struct({
  includeChanges: Schema.optionalKey(Schema.Boolean),
  previewVersionId: Schema.optionalKey(HistoryId),
});
export const RulesHistoryKind = Schema.Literals([
  "manual",
  "append",
  "confirmedDraft",
  "restore",
  "unknown",
]);
export const RulesHistoryEntry = Schema.Struct({
  ...HistoryChanges.fields,
  id: Schema.String,
  at: Schema.String,
  kind: RulesHistoryKind,
  /** The earliest retained pre-edit state has no preceding change to describe. */
  isBaseline: Schema.optionalKey(Schema.Literal(true)),
  threadId: Schema.optionalKey(Schema.String),
  restoredFromVersionId: Schema.optionalKey(Schema.String),
  restoreVersionId: Schema.NullOr(Schema.String),
  membersChanged: Schema.Boolean,
});
export const RulesRestorePreview = Schema.Struct({
  ...HistoryChanges.fields,
  memberChanges: HistoryChanges,
});
