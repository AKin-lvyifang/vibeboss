import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import { EnvironmentAuthorizationError } from "./auth.ts";
import {
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import type { VibeBossMember } from "./vibeboss.ts";
import { VibeBossLineStatus } from "./vibebossMobileAccess.ts";
import { TasteFields } from "./vibebossTaste.ts";

export const SYNC_DEVICE_LIMIT = 3;
export const SYNC_SKILL_MAX_BYTES = 10 * 1024 * 1024;

export function isSyncMemberUnconfigured(member: Pick<VibeBossMember, "providerInstanceId">) {
  return member.providerInstanceId.trim() === "";
}

const Id = TrimmedNonEmptyString.check(Schema.isMaxLength(256));
const Title = TrimmedNonEmptyString.check(Schema.isMaxLength(512));
const Limit = Schema.Literal(SYNC_DEVICE_LIMIT);
const SizeLimit = Schema.Literal(SYNC_SKILL_MAX_BYTES);
const Route = Schema.Literals(["direct", "custom", "vibeboss"]);
const Phase = Schema.Literals([
  "off",
  "disconnected",
  "checking",
  "backing_up",
  "initial_merge",
  "rejoining",
  "catching_up",
  "syncing",
  "synced",
  "paused",
]);
const Blocker = Schema.Literals([
  "waiting_online",
  "login_required",
  "subscription_required",
  "subscription_expired",
  "permission_denied",
  "update_required",
  "policy_disabled",
  "relink_required",
  "line_offline",
  "custom_tunnel_failed",
  "switch_to_custom",
  "device_mismatch",
  "folder_missing",
  "read_failed",
  "backup_failed",
  "write_failed",
  "rules_pending",
  "agent_missing",
  "identity_mismatch",
]);
const ProjectRef = Schema.Struct({ environmentId: EnvironmentId, projectId: ProjectId });
const Selection = Schema.Struct({
  personalMemory: Schema.Boolean,
  pitfallMemory: Schema.Boolean,
  leadRules: Schema.Boolean,
  globalRules: Schema.Boolean,
  members: Schema.Boolean,
  skills: Schema.Boolean,
  excludedSkillIds: Schema.Array(Id),
});
const ProjectPair = Schema.Struct({
  pairId: Id,
  title: Title,
  enabled: Schema.Boolean,
  projects: Schema.Array(ProjectRef),
});
const DeviceLimit = { count: NonNegativeInt, limit: Limit };
const SkillLimit = { skillId: Id, sizeBytes: NonNegativeInt, limitBytes: SizeLimit };
export const SyncIssue = Schema.Union([
  Schema.Struct({
    reason: Blocker,
    environmentId: EnvironmentId,
    pairId: Schema.optionalKey(Id),
    skillId: Schema.optionalKey(Id),
  }),
  Schema.Struct({ reason: Schema.Literal("device_limit"), ...DeviceLimit }),
  Schema.Struct({
    reason: Schema.Literal("skill_too_large"),
    environmentId: EnvironmentId,
    ...SkillLimit,
  }),
  Schema.Struct({
    reason: Schema.Literal("pitfall_limit"),
    environmentId: EnvironmentId,
    overflow: PositiveInt,
    limit: Schema.Literal(200),
  }),
  Schema.Struct({
    reason: Schema.Literal("member_unconfigured"),
    environmentId: EnvironmentId,
    memberId: Id,
    name: Title,
  }),
]);
export type SyncIssue = typeof SyncIssue.Type;

export const isSyncItemIssue = (issue: SyncIssue) =>
  (issue.reason === "folder_missing" || issue.reason === "read_failed") &&
  (issue.skillId !== undefined || issue.pairId !== undefined);

export class SyncError extends Schema.TaggedError<SyncError>()("SyncError", {
  reason: Schema.Literals([
    "version_conflict",
    "invalid_request",
    "not_found",
    "unavailable",
    "invalid_scope",
    "stale_join",
    "digest_mismatch",
    "too_large",
    "not_restorable",
    ...Blocker.literals,
  ]),
  environmentId: Schema.optionalKey(EnvironmentId),
  issues: Schema.optionalKey(Schema.Array(SyncIssue)),
}) {}
export class SyncDeviceLimitError extends Schema.TaggedError<SyncDeviceLimitError>()(
  "SyncDeviceLimitError",
  {
    ...DeviceLimit,
    requestedCount: NonNegativeInt,
  },
) {}

const Device = Schema.Struct({
  environmentId: EnvironmentId,
  label: Title,
  included: Schema.Boolean,
  online: Schema.Boolean,
  phase: Phase,
  issues: Schema.Array(SyncIssue),
  line: Schema.optionalKey(
    Schema.Struct({
      ...VibeBossLineStatus.fields,
      customConfigured: Schema.Boolean,
      canStartTrial: Schema.Boolean,
    }),
  ),
});
const Link = Schema.Struct({
  from: EnvironmentId,
  to: EnvironmentId,
  route: Schema.NullOr(Route),
  phase: Phase,
  issues: Schema.Array(SyncIssue),
});
const Result = Schema.Struct({
  mergeId: Id,
  finishedAt: IsoDateTime,
  added: NonNegativeInt,
  replaced: NonNegativeInt,
  skipped: NonNegativeInt,
  conflicts: NonNegativeInt,
});
export const SyncState = Schema.Struct({
  version: Id,
  catalogVersion: Id,
  historyVersion: Id,
  environmentId: EnvironmentId,
  enabled: Schema.Boolean,
  phase: Phase,
  devices: Schema.Array(Device),
  links: Schema.Array(Link),
  count: NonNegativeInt,
  limit: Schema.NullOr(Limit),
  issues: Schema.Array(SyncIssue),
  selection: Selection,
  pairs: Schema.Array(ProjectPair),
  progress: Schema.NullOr(Schema.Struct({ completed: NonNegativeInt, total: NonNegativeInt })),
  lastMerge: Schema.NullOr(Result),
});
export type SyncState = typeof SyncState.Type;

const CatalogProject = Schema.Struct({
  ...ProjectRef.fields,
  title: Title,
  repositoryKey: Schema.optionalKey(Id),
  repositoryFolder: Schema.optionalKey(Schema.String),
  // Display only. The settings RPC accepts registered project IDs, never paths.
  displayPath: Schema.String,
});
const Skill = Schema.Struct({
  skillId: Id,
  agent: Id,
  name: Title,
  description: Schema.String,
  environmentIds: Schema.Array(EnvironmentId),
  sizeBytes: NonNegativeInt,
  overLimit: Schema.Boolean,
});
export const SyncCatalog = Schema.Struct({
  version: Id,
  projects: Schema.Array(CatalogProject),
  skills: Schema.Array(Skill),
});
export type SyncCatalog = typeof SyncCatalog.Type;

const RelativePath = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(4096),
  Schema.makeFilter(
    (path) =>
      !/[\\:\0\r\n]/u.test(path) &&
      path.split("/").every((part) => part !== "" && part !== "." && part !== ".."),
    { expected: "a relative path without traversal" },
  ),
);
const Item = Schema.Union([
  Schema.Struct({ kind: Schema.Literals(["personalMemory", "leadRules", "commonRules"]) }),
  Schema.Struct({ kind: Schema.Literal("globalRules"), agent: Id }),
  Schema.Struct({ kind: Schema.Literal("member"), memberId: Id }),
  Schema.Struct({ kind: Schema.Literal("pitfall"), entryId: Id }),
  Schema.Struct({ kind: Schema.Literal("projectMemory"), pairId: Id, path: RelativePath }),
  Schema.Struct({ kind: Schema.Literal("skill"), skillId: Id, path: RelativePath }),
]);
const RecordRef = Schema.Struct({ recordId: Id });
const Revision = Schema.Struct({ expectedVersion: Id });
const HistoryEntry = Schema.Struct({
  ...RecordRef.fields,
  at: IsoDateTime,
  action: Schema.Literals([
    "enabled",
    "disabled",
    "joined",
    "disconnected",
    "merged",
    "caught_up",
    "created",
    "updated",
    "deleted",
    "conflict",
    "restored",
    "skipped",
  ]),
  mergeId: Schema.optionalKey(Id),
  source: EnvironmentId,
  item: Schema.optionalKey(Item),
  title: Schema.optionalKey(Title),
  issue: Schema.optionalKey(SyncIssue),
  restorable: Schema.Boolean,
});
export const SyncHistory = Schema.Struct({
  entries: Schema.Array(HistoryEntry),
  nextCursor: Schema.NullOr(Id),
});
export type SyncHistory = typeof SyncHistory.Type;
const Preview = Schema.Struct({
  source: EnvironmentId,
  modifiedAt: IsoDateTime,
  content: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("text"), text: Schema.String }),
    Schema.Struct({ kind: Schema.Literal("binary"), sizeBytes: NonNegativeInt }),
    Schema.Struct({ kind: Schema.Literal("deleted") }),
  ]),
});
export const SyncDiff = Schema.Struct({
  ...RecordRef.fields,
  currentVersion: Id,
  current: Preview,
  saved: Preview,
});
export type SyncDiff = typeof SyncDiff.Type;

const DistinctProjects = Schema.Array(ProjectRef).check(
  Schema.isMinLength(2),
  Schema.makeFilter(
    (projects) => new Set(projects.map((p) => p.environmentId)).size === projects.length,
    { expected: "one registered project per environment" },
  ),
);
const PageError = Schema.Union([SyncError, SyncDeviceLimitError, EnvironmentAuthorizationError]);
export const SYNC_METHODS = {
  vibebossSyncGetState: "vibeboss.sync.getState",
  vibebossSyncSubscribe: "vibeboss.sync.subscribe",
  vibebossSyncCatalog: "vibeboss.sync.catalog",
  vibebossSyncHistory: "vibeboss.sync.history",
  vibebossSyncDiff: "vibeboss.sync.diff",
  vibebossSyncSetEnabled: "vibeboss.sync.setEnabled",
  vibebossSyncSetContent: "vibeboss.sync.setContent",
  vibebossSyncSetMember: "vibeboss.sync.setMember",
  vibebossSyncSaveProject: "vibeboss.sync.saveProject",
  vibebossSyncRestore: "vibeboss.sync.restore",
} as const;

const Empty = Schema.Struct({});
const stateReply = { success: SyncState, error: PageError };
export const syncRpcs = [
  Rpc.make(SYNC_METHODS.vibebossSyncGetState, { payload: Empty, ...stateReply }),
  Rpc.make(SYNC_METHODS.vibebossSyncSubscribe, { payload: Empty, stream: true, ...stateReply }),
  Rpc.make(SYNC_METHODS.vibebossSyncCatalog, {
    payload: Schema.Struct({ version: Id }),
    success: SyncCatalog,
    error: PageError,
  }),
  Rpc.make(SYNC_METHODS.vibebossSyncHistory, {
    payload: Schema.Struct({
      version: Id,
      mergeId: Schema.optionalKey(Id),
      cursor: Schema.optionalKey(Id),
      limit: Schema.optionalKey(PositiveInt.check(Schema.isLessThanOrEqualTo(100))),
    }),
    success: SyncHistory,
    error: PageError,
  }),
  Rpc.make(SYNC_METHODS.vibebossSyncDiff, {
    payload: RecordRef,
    success: SyncDiff,
    error: PageError,
  }),
  Rpc.make(SYNC_METHODS.vibebossSyncSetEnabled, {
    payload: Schema.Struct({
      ...Revision.fields,
      enabled: Schema.Boolean,
      titles: Schema.optionalKey(Schema.Array(Schema.Struct({ pairId: Id, title: Title }))),
    }),
    ...stateReply,
  }),
  Rpc.make(SYNC_METHODS.vibebossSyncSetContent, {
    payload: Schema.Struct({ ...Revision.fields, selection: Selection }),
    ...stateReply,
  }),
  Rpc.make(SYNC_METHODS.vibebossSyncSetMember, {
    payload: Schema.Struct({
      ...Revision.fields,
      environmentId: EnvironmentId,
      included: Schema.Boolean,
    }),
    ...stateReply,
  }),
  Rpc.make(SYNC_METHODS.vibebossSyncSaveProject, {
    payload: Schema.Struct({
      ...Revision.fields,
      pairId: Schema.optionalKey(Id),
      title: Title,
      enabled: Schema.Boolean,
      projects: DistinctProjects,
    }),
    ...stateReply,
  }),
  Rpc.make(SYNC_METHODS.vibebossSyncRestore, {
    payload: Schema.Struct({
      ...Revision.fields,
      ...RecordRef.fields,
      expectedItemVersion: Id,
    }),
    ...stateReply,
  }),
] as const;

// Only the peer protocol includes join IDs, signatures and file bytes.
const Version = Schema.Struct({
  counters: Schema.Record(EnvironmentId, NonNegativeInt),
  modifiedAt: IsoDateTime,
  author: EnvironmentId,
  authorVersion: PositiveInt,
  wholeSkill: Schema.optionalKey(Schema.Literal(true)),
});
const Membership = Schema.Struct({ environmentId: EnvironmentId, joinId: Id });
const Group = Schema.Struct({
  groupId: Id,
  enabled: Schema.Boolean,
  version: Version,
  members: Schema.Array(Membership),
  selection: Selection,
  pairs: Schema.Array(ProjectPair),
  scopes: Schema.Array(Schema.Struct({ scopeId: Id, joinId: Id })),
});
const Session = Schema.Struct({
  groupId: Id,
  sender: Membership,
  receiver: Membership,
});
const Digest = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u));
const Entry = Schema.Struct({
  item: Item,
  version: Version,
  scopeId: Id,
  scopeJoinId: Id,
  digest: Schema.NullOr(Digest),
  sizeBytes: NonNegativeInt,
});
const ScopeStatus = Schema.Struct({
  scopeId: Id,
  status: Schema.Literals([
    "ready",
    "not_created",
    "folder_missing",
    "read_failed",
    "skill_too_large",
    "agent_missing",
  ]),
  sizeBytes: Schema.optionalKey(NonNegativeInt),
});
const Inventory = Schema.Struct({
  protocol: PositiveInt,
  wholeSkillMerge: Schema.optionalKey(Schema.Boolean),
  environmentId: EnvironmentId,
  time: IsoDateTime,
  publicKey: TrimmedNonEmptyString,
  publicOrigin: Schema.NullOr(Schema.String.check(Schema.isPattern(/^https:\/\/[a-z0-9.-]+$/iu))),
  group: Schema.NullOr(Group),
  devices: Schema.Array(Device),
  links: Schema.Array(Link),
  catalog: SyncCatalog,
  merge: Schema.NullOr(
    Schema.Struct({
      mergeId: Id,
      backedUp: Schema.Boolean,
      manifestReady: Schema.Boolean,
      /** Backup acknowledgements relayed across one-way connections for this merge only. */
      ready: Schema.optionalKey(Schema.Array(EnvironmentId)),
    }),
  ),
  scopes: Schema.Array(ScopeStatus),
  entries: Schema.Array(Entry),
});
const Proof = Schema.Struct({
  environmentId: EnvironmentId,
  challenge: Id,
  origin: Schema.String.check(Schema.isPattern(/^https:\/\/[a-z0-9.-]+$/iu)),
});
const Exchange = Schema.Struct({ action: Schema.Literal("exchange"), inventory: Inventory });
const Transfer = {
  ...Session.fields,
  entry: Entry,
};
const Content = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("deleted") }),
  Schema.Struct({ kind: Schema.Literal("text"), text: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("binary"), base64: Schema.String.check(Schema.isBase64()) }),
  Schema.Struct({ kind: Schema.Literal("member"), name: Title, note: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("pitfall"),
    ...TasteFields.fields,
    scene: Schema.NullOr(TasteFields.fields.scene),
  }),
]);
const PeerFailure = Schema.Union([SyncError, SyncDeviceLimitError]);

export const syncPeer = {
  check: {
    path: "/api/links/sync/check",
    request: Schema.Union([
      Schema.Struct({ action: Schema.Literal("prove"), ...Proof.fields }),
      Exchange,
    ]),
    reply: Schema.Union([
      Schema.Struct({
        action: Schema.Literal("prove"),
        ...Proof.fields,
        signature: TrimmedNonEmptyString,
      }),
      Exchange,
    ]),
    error: PeerFailure,
  },
  content: {
    path: "/api/links/sync/content",
    request: Schema.Union([
      Schema.Struct({ action: Schema.Literal("read"), ...Transfer }),
      Schema.Struct({ action: Schema.Literal("write"), ...Transfer, content: Content }),
    ]),
    reply: Schema.Union([
      Schema.Struct({ action: Schema.Literal("read"), entry: Entry, content: Content }),
      Schema.Struct({ action: Schema.Literal("write"), entry: Entry, applied: Schema.Boolean }),
    ]),
    error: PeerFailure,
  },
  events: {
    path: "/api/links/sync/events",
    request: Session,
    event: Schema.Struct({
      ...Session.fields,
      revision: Id,
      change: Schema.Literals(["group", "catalog", "items", "line"]),
    }),
    error: PeerFailure,
  },
} as const;
