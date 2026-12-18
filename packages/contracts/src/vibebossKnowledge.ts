import * as Schema from "effect/Schema";

import { VibeBossReviewModel } from "./vibeboss.ts";

export const VibeBossKnowledgeDocType = Schema.Literals([
  "md",
  "pptx",
  "docx",
  "xlsx",
  "html",
  "pdf",
  "other",
]);
export type VibeBossKnowledgeDocType = typeof VibeBossKnowledgeDocType.Type;

/** One file in the knowledge folder. Paths are relative to the folder, with `/` separators. */
export const VibeBossKnowledgeDoc = Schema.Struct({
  generated: Schema.optionalKey(
    Schema.Struct({
      kind: Schema.Literal("topic"),
      id: Schema.String,
      revision: Schema.Int,
      protected: Schema.Boolean,
      updateId: Schema.NullOr(Schema.String),
      points: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          revision: Schema.Int,
          title: Schema.String,
          path: Schema.String,
        }),
      ),
    }),
  ),
  path: Schema.String,
  name: Schema.String,
  type: VibeBossKnowledgeDocType,
  size: Schema.Number,
  modifiedAt: Schema.String,
  /** False until the organizer has named and filed it. */
  organized: Schema.Boolean,
  /** Unorganized on purpose (its organizing was undone); the automatic run leaves it alone. */
  held: Schema.Boolean,
  /** Top-level folder; empty while unorganized. */
  category: Schema.String,
  /** Second-level folder inside the category. */
  group: Schema.String,
  /** Versions of one document share a topic. */
  topic: Schema.String,
  version: Schema.String,
  /** The document's own date, YYYY-MM-DD; empty while unorganized. */
  date: Schema.String,
  audience: Schema.String,
  summary: Schema.String,
  /** The name the file arrived with. */
  originalName: Schema.String,
  /** "changed" when the file was modified after its last upload to Feishu. */
  feishu: Schema.Literals(["none", "synced", "changed"]),
  feishuUrl: Schema.NullOr(Schema.String),
});
export type VibeBossKnowledgeDoc = typeof VibeBossKnowledgeDoc.Type;

export const VibeBossKnowledgeMove = Schema.Struct({ from: Schema.String, to: Schema.String });
export type VibeBossKnowledgeMove = typeof VibeBossKnowledgeMove.Type;

/** One organizer run, kept so it can be undone. */
export const VibeBossKnowledgeLogEntry = Schema.Struct({
  id: Schema.String,
  at: Schema.String,
  moves: Schema.Array(VibeBossKnowledgeMove),
  undone: Schema.Boolean,
});
export type VibeBossKnowledgeLogEntry = typeof VibeBossKnowledgeLogEntry.Type;

export const VibeBossKnowledgeConfig = Schema.Struct({
  version: Schema.Literal(1),
  /** Null until the user picks a folder or accepts the default. */
  folder: Schema.NullOr(Schema.String),
  /** The model that names and files documents; unset falls back to the text generation model. */
  organizerModel: Schema.optional(VibeBossReviewModel),
});
export type VibeBossKnowledgeConfig = typeof VibeBossKnowledgeConfig.Type;

export const VIBE_BOSS_KNOWLEDGE_PAGE_SIZE = 48;
export const VIBE_BOSS_KNOWLEDGE_CACHE_MS = 5_000;

export const VibeBossKnowledgeScanStatus = Schema.Literals(["complete", "partial", "unavailable"]);
export type VibeBossKnowledgeScanStatus = typeof VibeBossKnowledgeScanStatus.Type;

export const VibeBossKnowledgeCount = Schema.Struct({ name: Schema.String, count: Schema.Number });
export type VibeBossKnowledgeCount = typeof VibeBossKnowledgeCount.Type;

export const VibeBossKnowledgeSummary = Schema.Struct({
  total: Schema.Number,
  unorganized: Schema.Number,
  unsynced: Schema.Number,
  hasSynced: Schema.Boolean,
  automaticKey: Schema.String,
  splitRetryAfterMs: Schema.optionalKey(Schema.Number),
  categories: Schema.Array(VibeBossKnowledgeCount),
  activity: Schema.Array(VibeBossKnowledgeCount),
  updatedThisWeek: Schema.Number,
  revision: Schema.String,
});
export type VibeBossKnowledgeSummary = typeof VibeBossKnowledgeSummary.Type;

export const VibeBossKnowledgeGetStateInput = Schema.Struct({
  fresh: Schema.optional(Schema.Boolean),
  paged: Schema.optional(Schema.Boolean),
});
export type VibeBossKnowledgeGetStateInput = typeof VibeBossKnowledgeGetStateInput.Type;

export const VibeBossKnowledgeListInput = Schema.Struct({
  offset: Schema.optional(Schema.Int),
  query: Schema.optional(Schema.String),
  /** Null selects unorganized files. Omit it to search all categories. */
  category: Schema.optional(Schema.NullOr(Schema.String)),
  group: Schema.optional(Schema.String),
  view: Schema.optional(Schema.Literal("groups")),
  /** The summary revision lets a client invalidate its page cache after a refresh. */
  revision: Schema.optional(Schema.String),
});
export type VibeBossKnowledgeListInput = typeof VibeBossKnowledgeListInput.Type;

export const VibeBossKnowledgeListResult = Schema.Struct({
  /** A stale request gets the first page of this revision, never the old offset in a new list. */
  revision: Schema.optional(Schema.String),
  docs: Schema.Array(VibeBossKnowledgeDoc),
  groups: Schema.Array(VibeBossKnowledgeCount),
  total: Schema.Number,
  offset: Schema.Number,
  scanStatus: VibeBossKnowledgeScanStatus,
});
export type VibeBossKnowledgeListResult = typeof VibeBossKnowledgeListResult.Type;

export const VibeBossKnowledgeState = Schema.Struct({
  config: VibeBossKnowledgeConfig,
  defaultFolder: Schema.String,
  /** Categories in display order, including empty ones. */
  categories: Schema.Array(Schema.String),
  /** Without a summary this is the full list. Paged reads include the first page and mutations omit its rows. */
  docs: Schema.Array(VibeBossKnowledgeDoc),
  log: Schema.Array(VibeBossKnowledgeLogEntry),
  summary: Schema.optional(VibeBossKnowledgeSummary),
  scanStatus: Schema.optional(VibeBossKnowledgeScanStatus),
  /** The index file agents read first; null until a folder is set. */
  indexPath: Schema.NullOr(Schema.String),
});
export type VibeBossKnowledgeState = typeof VibeBossKnowledgeState.Type;

export function pageKnowledgeDocuments(
  state: VibeBossKnowledgeState,
  input: VibeBossKnowledgeListInput,
): VibeBossKnowledgeListResult {
  const query = input.query?.trim().toLowerCase() ?? "";
  const matching =
    query === "" && input.category === undefined && input.group === undefined
      ? state.docs
      : state.docs.filter((doc) => {
          if (
            input.category === null
              ? doc.organized
              : input.category !== undefined && doc.category !== input.category
          ) {
            return false;
          }
          if (input.group !== undefined && doc.group !== input.group) return false;
          return (
            query === "" ||
            [
              doc.name,
              doc.summary,
              doc.audience,
              doc.originalName,
              doc.group,
              doc.path,
              doc.topic,
            ].some((text) => text.toLowerCase().includes(query))
          );
        });
  const groups = new Map<string, number>();
  if (input.view === "groups") {
    for (const doc of matching) groups.set(doc.group, (groups.get(doc.group) ?? 0) + 1);
  }
  const total = input.view === "groups" ? groups.size : matching.length;
  const last = Math.max(0, Math.ceil(total / VIBE_BOSS_KNOWLEDGE_PAGE_SIZE) - 1);
  const revision = state.summary?.revision;
  const requested =
    revision !== undefined && input.revision !== undefined && revision !== input.revision
      ? 0
      : (input.offset ?? 0);
  const offset = Math.min(Math.max(requested, 0), last * VIBE_BOSS_KNOWLEDGE_PAGE_SIZE);
  const end = offset + VIBE_BOSS_KNOWLEDGE_PAGE_SIZE;
  return {
    revision,
    docs: input.view === "groups" ? [] : matching.slice(offset, end),
    groups: [...groups].slice(offset, end).map(([name, count]) => ({ name, count })),
    total,
    offset,
    scanStatus: state.scanStatus ?? "complete",
  };
}

export const VibeBossKnowledgeSaveConfigInput = Schema.Struct({
  config: VibeBossKnowledgeConfig,
  paged: Schema.optional(Schema.Boolean),
});
export type VibeBossKnowledgeSaveConfigInput = typeof VibeBossKnowledgeSaveConfigInput.Type;

export const VibeBossKnowledgeOrganizeResult = Schema.Struct({
  state: VibeBossKnowledgeState,
  organized: Schema.Number,
  /** Why some files stayed unorganized, when they did. */
  modelError: Schema.NullOr(Schema.String),
});
export type VibeBossKnowledgeOrganizeResult = typeof VibeBossKnowledgeOrganizeResult.Type;

export const VibeBossKnowledgeOrganizeInput = Schema.Struct({
  /** Also organize files whose organizing was undone. */
  includeHeld: Schema.optional(Schema.Boolean),
  paged: Schema.optional(Schema.Boolean),
});
export type VibeBossKnowledgeOrganizeInput = typeof VibeBossKnowledgeOrganizeInput.Type;

export const VibeBossKnowledgeUndoInput = Schema.Struct({
  logId: Schema.String,
  paged: Schema.optional(Schema.Boolean),
});
export type VibeBossKnowledgeUndoInput = typeof VibeBossKnowledgeUndoInput.Type;

/** Whether a conversation's agent is told about the knowledge base, and which part of it. */
/**
 * A cloud knowledge source: a library an agent's MCP tools listed, or a link the user pasted (a
 * Feishu folder, a wiki space…). VibeBoss never reads it; agents reach it with their own tools.
 */
export const VibeBossKnowledgeCloudLibrary = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.String,
  url: Schema.optional(Schema.NullOr(Schema.String)),
  /** The MCP server or service that reaches it, as the listing agent named it; empty for a link. */
  source: Schema.optional(Schema.String),
  /** "ready" can be searched; the others return nothing yet. */
  status: Schema.Literals(["ready", "building", "empty"]),
});
export type VibeBossKnowledgeCloudLibrary = typeof VibeBossKnowledgeCloudLibrary.Type;

export const VibeBossKnowledgeSelection = Schema.Struct({
  enabled: Schema.Boolean,
  /** Null loads every category. */
  categories: Schema.NullOr(Schema.Array(Schema.String)),
  /** Ids of the cloud libraries this conversation also searches. */
  cloud: Schema.optional(Schema.Array(Schema.String)),
});
export type VibeBossKnowledgeSelection = typeof VibeBossKnowledgeSelection.Type;

export const VibeBossKnowledgeSelectionInput = Schema.Struct({
  threadId: Schema.String,
  /** A disabled conversation only needs categories when its menu is opened. */
  includeCategories: Schema.optional(Schema.Boolean),
  /** The thread's project, which supplies the default for its new conversations. */
  projectId: Schema.NullOr(Schema.String),
});
export type VibeBossKnowledgeSelectionInput = typeof VibeBossKnowledgeSelectionInput.Type;

export const VibeBossKnowledgeSelectionState = Schema.Struct({
  /** False until a knowledge folder is set; the composer then offers nothing to load. */
  available: Schema.Boolean,
  selection: VibeBossKnowledgeSelection,
  /** The selection equals the project's default. */
  isProjectDefault: Schema.Boolean,
  categories: Schema.Array(Schema.String),
  /** The cloud libraries the user added; a conversation picks among these. */
  cloudLibraries: Schema.Array(VibeBossKnowledgeCloudLibrary),
});
export type VibeBossKnowledgeSelectionState = typeof VibeBossKnowledgeSelectionState.Type;

export const VibeBossKnowledgeSetSelectionInput = Schema.Struct({
  threadId: Schema.String,
  projectId: Schema.NullOr(Schema.String),
  selection: VibeBossKnowledgeSelection,
  /** Also make this the default for the project's new conversations. */
  asProjectDefault: Schema.optional(Schema.Boolean),
});
export type VibeBossKnowledgeSetSelectionInput = typeof VibeBossKnowledgeSetSelectionInput.Type;

/** What the Feishu sync conversation is started with. */
export const VibeBossKnowledgeFeishuSyncTask = Schema.Struct({
  /** How many files are new or changed since their last upload. */
  pending: Schema.Number,
  /** The first message of the conversation that does the upload. */
  prompt: Schema.String,
});
export type VibeBossKnowledgeFeishuSyncTask = typeof VibeBossKnowledgeFeishuSyncTask.Type;

/**
 * An installed knowledge plugin: a folder with a manifest that teaches agents one service's MCP
 * tools (how to list its libraries and search them). Without one, cloud sources are plain links.
 */
export const VibeBossKnowledgePlugin = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.String,
  consoleUrl: Schema.NullOr(Schema.String),
  /** How many libraries the last catalog fetch saw, and when; null until one has run. */
  catalogTotal: Schema.Number,
  catalogUpdatedAt: Schema.NullOr(Schema.String),
});
export type VibeBossKnowledgePlugin = typeof VibeBossKnowledgePlugin.Type;

export const VibeBossKnowledgeCloudState = Schema.Struct({
  libraries: Schema.Array(VibeBossKnowledgeCloudLibrary),
  plugins: Schema.Array(VibeBossKnowledgePlugin),
  /** The Feishu folder local files are synced to, once a sync has created it. */
  feishuFolderUrl: Schema.NullOr(Schema.String),
});
export type VibeBossKnowledgeCloudState = typeof VibeBossKnowledgeCloudState.Type;

export const VibeBossKnowledgeCloudSaveInput = Schema.Struct({
  libraries: Schema.Array(VibeBossKnowledgeCloudLibrary),
});
export type VibeBossKnowledgeCloudSaveInput = typeof VibeBossKnowledgeCloudSaveInput.Type;

export const VibeBossKnowledgeCloudCatalogInput = Schema.Struct({
  pluginId: Schema.String,
  query: Schema.String,
  onlyReady: Schema.Boolean,
});
export type VibeBossKnowledgeCloudCatalogInput = typeof VibeBossKnowledgeCloudCatalogInput.Type;

export const VibeBossKnowledgeCloudCatalogResult = Schema.Struct({
  total: Schema.Number,
  matched: Schema.Number,
  /** The first matches only; the user narrows the list by searching. */
  items: Schema.Array(VibeBossKnowledgeCloudLibrary),
});
export type VibeBossKnowledgeCloudCatalogResult = typeof VibeBossKnowledgeCloudCatalogResult.Type;

export const VibeBossKnowledgePluginInstallInput = Schema.Struct({ folder: Schema.String });
export type VibeBossKnowledgePluginInstallInput = typeof VibeBossKnowledgePluginInstallInput.Type;

export const VibeBossKnowledgePluginRemoveInput = Schema.Struct({ id: Schema.String });
export type VibeBossKnowledgePluginRemoveInput = typeof VibeBossKnowledgePluginRemoveInput.Type;

/** With `check`, the task asks an agent whether its tools can read that one source instead. */
export const VibeBossKnowledgeCloudPrepareInput = Schema.Struct({
  pluginId: Schema.optional(Schema.String),
  check: Schema.optional(VibeBossKnowledgeCloudLibrary),
});
export type VibeBossKnowledgeCloudPrepareInput = typeof VibeBossKnowledgeCloudPrepareInput.Type;

/** The first message of the conversation that fetches the catalog through the agent's MCP tools. */
export const VibeBossKnowledgeCloudCatalogTask = Schema.Struct({ prompt: Schema.String });
export type VibeBossKnowledgeCloudCatalogTask = typeof VibeBossKnowledgeCloudCatalogTask.Type;

// Generated point history is distinct from the original-document move log.
export const KnowledgePointFields = Schema.Struct({
  title: Schema.NonEmptyString,
  type: Schema.Literals(["术语", "口径", "规则", "流程", "问答", "原理"]),
  aliases: Schema.Array(Schema.NonEmptyString),
  scope: Schema.NonEmptyString,
  body: Schema.NonEmptyString,
});
export type KnowledgePointFields = typeof KnowledgePointFields.Type;

const KnowledgeVersion = Schema.Struct({
  ...KnowledgePointFields.fields,
  topic: Schema.optionalKey(Schema.String),
  revision: Schema.Int,
  sources: Schema.Array(
    Schema.Union([
      Schema.Struct({
        kind: Schema.Literal("document"),
        path: Schema.String,
        revision: Schema.String,
        page: Schema.optionalKey(Schema.Int),
        section: Schema.optionalKey(Schema.String),
        quote: Schema.String,
      }),
      Schema.Struct({
        kind: Schema.Literal("conversation"),
        threadId: Schema.String,
        messageId: Schema.String,
        role: Schema.optionalKey(Schema.Literals(["user", "assistant"])),
        confirmedBy: Schema.optionalKey(Schema.String),
        confirmedAt: Schema.optionalKey(Schema.String),
        quote: Schema.String,
      }),
      Schema.Struct({ kind: Schema.Literal("point"), id: Schema.String, revision: Schema.Int }),
    ]),
  ),
});
export const KnowledgeChangeInput = Schema.Struct({
  updateId: Schema.NonEmptyString,
  entryId: Schema.NonEmptyString,
});
export type KnowledgeChangeInput = typeof KnowledgeChangeInput.Type;
export const KnowledgeEditInput = Schema.Struct({
  ...KnowledgeChangeInput.fields,
  point: KnowledgePointFields,
});
export type KnowledgeEditInput = typeof KnowledgeEditInput.Type;
export const KnowledgeEditTopicInput = Schema.Struct({
  ...KnowledgeChangeInput.fields,
  topic: Schema.Struct({ title: Schema.NonEmptyString, body: Schema.NonEmptyString }),
});
export type KnowledgeEditTopicInput = typeof KnowledgeEditTopicInput.Type;
const KnowledgeCorrection = Schema.Struct({
  path: Schema.String,
  revision: Schema.String,
  original: Schema.String,
  replacement: Schema.String,
  changedAt: Schema.String,
});
export type KnowledgeCorrection = typeof KnowledgeCorrection.Type;
const KnowledgeChangeSummary = Schema.Struct({
  origin: Schema.optionalKey(Schema.Literals(["user", "confirmed_ai"])),
  confirmedAt: Schema.optionalKey(Schema.String),
  ...KnowledgeChangeInput.fields,
  kind: Schema.optionalKey(Schema.Literals(["point", "topic"])),
  title: Schema.String,
  path: Schema.String,
  action: Schema.Literals(["add", "revise", "edit", "undo", "skipped"]),
  reason: Schema.NullOr(Schema.String),
  current: Schema.Boolean,
  corrections: Schema.Array(KnowledgeCorrection),
});
const KnowledgeTopicVersion = Schema.Struct({
  ...KnowledgeVersion.fields,
  type: Schema.Literal("主题"),
});
export const KnowledgeChangeDetail = Schema.Struct({
  ...KnowledgeChangeSummary.fields,
  topic: Schema.optionalKey(
    Schema.Struct({
      before: Schema.NullOr(KnowledgeTopicVersion),
      after: Schema.NullOr(KnowledgeTopicVersion),
    }),
  ),
  before: Schema.NullOr(KnowledgeVersion),
  after: Schema.NullOr(KnowledgeVersion),
});
export type KnowledgeChangeDetail = typeof KnowledgeChangeDetail.Type;
export const KnowledgeConversationInput = Schema.Struct({
  threadId: Schema.optionalKey(Schema.NonEmptyString),
});
export type KnowledgeConversationInput = typeof KnowledgeConversationInput.Type;
export const KnowledgeUpdatesInput = Schema.Struct({
  ...KnowledgeConversationInput.fields,
  updateId: Schema.optionalKey(Schema.NonEmptyString),
  originalPath: Schema.optionalKey(Schema.NonEmptyString),
  before: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))),
});
export type KnowledgeUpdatesInput = typeof KnowledgeUpdatesInput.Type;
const KnowledgeUpdate = Schema.Struct({
  truncatedReplies: Schema.optionalKey(Schema.Int),
  id: Schema.String,
  createdAt: Schema.String,
  source: Schema.Literals(["document", "conversation", "manual"]),
  projectId: Schema.NullOr(Schema.String),
  projectTitle: Schema.NullOr(Schema.String),
  threadId: Schema.NullOr(Schema.String),
  threadTitle: Schema.NullOr(Schema.String),
  reworded: Schema.Boolean,
  counts: Schema.Struct({
    added: Schema.Int,
    revised: Schema.Int,
    conflicts: Schema.Int,
    skipped: Schema.Int,
    deferred: Schema.Int,
    topics: Schema.optionalKey(Schema.Int),
  }),
  notice: Schema.NullOr(Schema.String),
  items: Schema.Array(KnowledgeChangeSummary),
  limits: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      reason: Schema.String,
      calls: Schema.Int,
      processed: Schema.Int,
      total: Schema.Int,
    }),
  ),
});
export const KnowledgeUpdates = Schema.Struct({
  updates: Schema.Array(KnowledgeUpdate),
  nextBefore: Schema.NullOr(Schema.Int),
});
export type KnowledgeUpdates = typeof KnowledgeUpdates.Type;
export const KnowledgeOverview = Schema.Struct({
  enabled: Schema.Boolean,
  pendingCount: Schema.Int,
  deferredCount: Schema.Int,
  running: Schema.Boolean,
  lastUpdate: Schema.NullOr(KnowledgeUpdate),
  totals: Schema.Struct({ points: Schema.Int, topics: Schema.Int, updates: Schema.Int }),
});
export type KnowledgeOverview = typeof KnowledgeOverview.Type;
export const KnowledgeOrganizeNowResult = Schema.Struct({
  status: Schema.Literals(["committed", "empty", "running", "disabled", "failed", "partial"]),
  updateIds: Schema.Array(Schema.String),
  pendingCount: Schema.Int,
  failedCount: Schema.Int,
});
export type KnowledgeOrganizeNowResult = typeof KnowledgeOrganizeNowResult.Type;
