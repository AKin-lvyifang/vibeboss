import * as Rpc from "effect/rpc/Rpc";
import { EnvironmentAuthorizationError } from "./auth.ts";
import * as Schema from "effect/Schema";
import {
  ForwardCompatibleArray,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { MarketTargetKind, VibeBossAgentKind } from "./vibeboss.ts";

export const MARKET_METHODS = {
  vibebossMarketList: "vibeboss.market.list",
  vibebossMarketRead: "vibeboss.market.read",
  vibebossMarketInstall: "vibeboss.market.install",
  vibebossMarketRemove: "vibeboss.market.remove",
  vibebossMarketUndoRemove: "vibeboss.market.undoRemove",
} as const;

export const MARKET_MAX_ZIP_BYTES = 5 * 1024 * 1024;
export const MarketId = Schema.String.check(
  Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,199}$/u),
);
export const MarketText = Schema.Struct({ zh: TrimmedNonEmptyString, en: TrimmedNonEmptyString });
export type MarketText = typeof MarketText.Type;
export const MarketDate = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u));
export const MarketDigest = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u));
const Agents = Schema.NonEmptyArray(VibeBossAgentKind).check(Schema.isUnique());

export const MarketPackage = Schema.Struct({
  sha256: MarketDigest,
  bytes: PositiveInt.check(Schema.isLessThanOrEqualTo(MARKET_MAX_ZIP_BYTES)),
  unpackedBytes: PositiveInt,
  files: PositiveInt,
});
export type MarketPackage = typeof MarketPackage.Type;

// An upstream skill may publish only its original description, with no examples or details.
const DescriptionText = Schema.Struct({ zh: Schema.String, en: Schema.String });
export const MarketDescription = Schema.Struct({
  id: MarketId,
  kind: Schema.optionalKey(Schema.Literal("skill")),
  label: Schema.Literals(["official", "verified", "community"]),
  name: MarketText,
  summary: DescriptionText,
  detail: DescriptionText,
  tags: Schema.Array(MarketText),
  examples: Schema.Array(MarketText),
  needs: Schema.Array(MarketText),
  safetyNotes: Schema.optionalKey(Schema.Array(MarketText)),
  changes: Schema.optionalKey(MarketText),
  author: TrimmedNonEmptyString,
  distribution: Schema.optionalKey(Schema.Literal("community")),
  commit: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[a-f0-9]{40}$/u))),
  repoId: Schema.optionalKey(PositiveInt),
  ownerId: Schema.optionalKey(PositiveInt),
  licenseText: Schema.optionalKey(Schema.String),
  license: TrimmedNonEmptyString,
  agents: Schema.optionalKey(Agents),
  displayVersion: Schema.optionalKey(TrimmedNonEmptyString),
});
const Listing = {
  ...MarketDescription.fields,
  source: Schema.String.check(Schema.isPattern(/^https:\/\/github\.com\/[^\s]+$/u)),
  updatedAt: MarketDate,
};
const Archive = {
  folder: MarketId,
  package: MarketPackage,
  legacyVersion: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[a-f0-9]{12}$/u))),
};
export const MarketMember = Schema.Struct({ id: MarketId, name: MarketText });
export type MarketMember = typeof MarketMember.Type;
export const MarketLark = Schema.Struct({
  via: Schema.Literal("lark-cli"),
  members: Schema.NonEmptyArray(MarketMember),
  renamed: Schema.optionalKey(Schema.Record(MarketId, Schema.NonEmptyArray(MarketId))),
});

// A listing is the unit of installation and counting. Archives are addressed by folder and digest.
export const MarketSkill = Schema.Union([
  Schema.Struct({ ...Listing, via: Schema.Literal("zip"), ...Archive }),
  Schema.Struct({
    ...Listing,
    via: Schema.Literal("bundle"),
    members: Schema.NonEmptyArray(Schema.Struct({ ...MarketMember.fields, ...Archive })),
  }),
  Schema.Struct({ ...Listing, ...MarketLark.fields }),
]);
export type MarketSkill = typeof MarketSkill.Type;

export const MarketGroup = Schema.Struct({
  id: MarketId,
  name: MarketText,
  skills: Schema.NonEmptyArray(MarketId),
});
export const MarketPackageBase = Schema.String.check(
  Schema.isPattern(/^(?:packages\/|https:\/\/[^/?#@\s]+\/(?:[^?#\s]+\/)?skills\/)$/u),
);
export const MarketPublication = Schema.Struct({
  format: Schema.Literal(1),
  updatedAt: IsoDateTime,
  packageBase: MarketPackageBase,
  groups: Schema.Array(MarketGroup),
  featured: Schema.Array(MarketId),
  skills: Schema.Array(MarketSkill),
  plugins: Schema.optionalKey(Schema.Array(Schema.Unknown)),
});
// A publisher must reject every malformed entry. A reader can skip newer entry types.
export const MarketIndex = Schema.Struct({
  ...MarketPublication.fields,
  skills: ForwardCompatibleArray(MarketSkill),
});
export type MarketIndex = typeof MarketIndex.Type;

export const MarketFailure = Schema.Literals([
  "offline",
  "bad_package",
  "write_failed",
  "not_found",
  "delist",
  "disable",
]);
export type MarketFailure = typeof MarketFailure.Type;
export class MarketError extends Schema.TaggedError<MarketError>()("MarketError", {
  reason: MarketFailure,
  policyReason: Schema.optionalKey(Schema.String),
}) {}

export const MarketInstallState = Schema.Struct({
  kind: MarketTargetKind,
  codexPrivateOnly: Schema.optionalKey(Schema.Boolean),
  state: Schema.Literals(["missing", "installed", "outdated", "own"]),
  installedVersion: Schema.optionalKey(TrimmedNonEmptyString),
  disabledBackupPath: Schema.optionalKey(TrimmedNonEmptyString),
  disabledReason: Schema.optionalKey(TrimmedNonEmptyString),
  // Null until the update dialog requests a comparison against the selected package.
  backupCount: Schema.NullOr(NonNegativeInt),
  memberIds: Schema.optionalKey(Schema.Array(MarketId)),
});
export type MarketInstallState = typeof MarketInstallState.Type;
export const MarketDownloads = Schema.Struct({ total: NonNegativeInt, week: NonNegativeInt });
export type MarketDownloads = typeof MarketDownloads.Type;

export const MarketListInput = Schema.Struct({
  targetVersion: Schema.optionalKey(Schema.Literal(2)),
  refresh: Schema.optionalKey(Schema.Boolean),
  previewId: Schema.optionalKey(MarketId),
});
export type MarketListInput = typeof MarketListInput.Type;
export const MarketListResult = Schema.Struct({
  targetVersion: Schema.optionalKey(Schema.Literal(2)),
  index: MarketIndex,
  checkedAt: Schema.NullOr(IsoDateTime),
  offline: Schema.Boolean,
  larkCli: Schema.NullOr(Schema.Boolean),
  downloads: Schema.NullOr(Schema.Record(MarketId, MarketDownloads)),
  installs: Schema.Record(MarketId, Schema.Array(MarketInstallState)),
});
export type MarketListResult = typeof MarketListResult.Type;

export const MarketBuiltinId = Schema.Literals(["vibeboss-create-skill", "vibeboss-create-plugin"]);
export type MarketBuiltinId = typeof MarketBuiltinId.Type;
export const MarketReadInput = Schema.Union([
  Schema.Struct({
    kind: Schema.optionalKey(Schema.Literal("skill")),
    id: MarketId,
    memberId: Schema.optionalKey(MarketId),
    path: Schema.optionalKey(TrimmedNonEmptyString),
  }),
  Schema.Struct({ kind: Schema.Literal("builtin"), id: MarketBuiltinId }),
]);
export type MarketReadInput = typeof MarketReadInput.Type;
export const MarketReadResult = Schema.Struct({
  files: Schema.Array(TrimmedNonEmptyString),
  path: TrimmedNonEmptyString,
  text: Schema.String,
});
export type MarketReadResult = typeof MarketReadResult.Type;

export const MarketInstallInput = Schema.Struct({
  kind: Schema.optionalKey(Schema.Literal("skill")),
  id: MarketId,
  kinds: Schema.NonEmptyArray(MarketTargetKind).check(Schema.isUnique()),
});
export type MarketInstallInput = typeof MarketInstallInput.Type;
export const MarketRemoveInput = MarketInstallInput;
export type MarketRemoveInput = typeof MarketRemoveInput.Type;
export const MarketUndoRemoveInput = Schema.Struct({
  ...MarketRemoveInput.fields,
  at: IsoDateTime,
});
export type MarketUndoRemoveInput = typeof MarketUndoRemoveInput.Type;

export const MarketAgentResult = Schema.Struct({
  ...MarketInstallState.fields,
  changed: Schema.Boolean,
  failure: Schema.optionalKey(MarketFailure),
  savedCount: NonNegativeInt,
  backupPath: Schema.optionalKey(TrimmedNonEmptyString),
});
export type MarketAgentResult = typeof MarketAgentResult.Type;
export const MarketInstallResult = Schema.Struct({
  id: MarketId,
  // A bundle update may move retired members to the same backups as an uninstall.
  at: Schema.optionalKey(IsoDateTime),
  results: Schema.NonEmptyArray(MarketAgentResult),
});
export type MarketInstallResult = typeof MarketInstallResult.Type;
export const MarketRemoveResult = Schema.Struct({ ...MarketInstallResult.fields, at: IsoDateTime });
export type MarketRemoveResult = typeof MarketRemoveResult.Type;
export const MarketUndoRemoveResult = MarketInstallResult;
export type MarketUndoRemoveResult = typeof MarketUndoRemoveResult.Type;

const error = Schema.Union([MarketError, EnvironmentAuthorizationError]);
export const marketRpcs = [
  Rpc.make(MARKET_METHODS.vibebossMarketList, {
    payload: MarketListInput,
    success: MarketListResult,
    error,
  }),
  Rpc.make(MARKET_METHODS.vibebossMarketRead, {
    payload: MarketReadInput,
    success: MarketReadResult,
    error,
  }),
  Rpc.make(MARKET_METHODS.vibebossMarketInstall, {
    payload: MarketInstallInput,
    success: MarketInstallResult,
    error,
  }),
  Rpc.make(MARKET_METHODS.vibebossMarketRemove, {
    payload: MarketRemoveInput,
    success: MarketRemoveResult,
    error,
  }),
  Rpc.make(MARKET_METHODS.vibebossMarketUndoRemove, {
    payload: MarketUndoRemoveInput,
    success: MarketUndoRemoveResult,
    error,
  }),
] as const;
