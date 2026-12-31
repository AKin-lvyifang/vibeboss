// VibeBoss: personal memory. Lasting facts about the user, written first into
// every agent's rule file (the config's `sharedRules`). The main agent adds to it with a tool,
// a model builds it from past conversations and tidies it once a day, and every change is logged
// so the user can inspect changes and restore a saved version.
// oxlint-disable effecttsgo/node-builtin-import -- ids for log entries.
import * as NodeCrypto from "node:crypto";

import type { ServerProvider } from "@t3tools/contracts/server";
import {
  VibeBossError,
  type VibeBossConfig,
  type VibeBossPersonalMemoryResolvePreviewInput,
  type VibeBossPersonalMemoryRun,
  type VibeBossPersonalMemoryRunMode,
  type VibeBossPersonalMemoryState,
  type VibeBossSaveConfigInput,
} from "@t3tools/contracts/vibeboss";
import type {
  PersonalHistoryInput,
  PersonalRestoreInput,
} from "@t3tools/contracts/vibebossHistory";
import type { TasteEntry } from "@t3tools/contracts/vibebossTaste";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import { historyChanges } from "./HistoryChanges.ts";
import * as Facts from "./PersonalMemoryFacts.ts";
import type { Change } from "./PersonalMemoryHistory.ts";
import * as History from "./PersonalMemoryHistory.ts";
import * as Tidy from "./PersonalMemoryTidy.ts";
import * as Drafts from "./RuleDrafts.ts";
import { configVersion, restoreRevision, serialized } from "./RulesVersions.ts";
export { diffLines } from "./PersonalMemoryHistory.ts";

import * as ServerConfig from "../config.ts";
import * as TasteStore from "./TasteStore.ts";
import * as VibeBoss from "./VibeBoss.ts";
import { ownerMessageFilter } from "./ownerMessages.ts";

export const HARD_LIMIT = 16000;
const LOG_SHOWN = 100;
const TIDY_HOURS = 24;
const TIDY_MIN_CONVERSATIONS = 3;

export type Ask = (prompt: string) => Effect.Effect<string, VibeBossError>;

const fail = (detail: string) => (cause: unknown) => new VibeBossError({ detail, cause });

const isContent = (line: string) => line.trim() !== "";
const normalize = (line: string) =>
  line
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "")
    .replace(/\s+/g, "")
    .toLowerCase();

const bullet = (line: string) => {
  const text = line.trim();
  return /^(?:[-*+]|\d+[.)])\s/.test(text) ? text : `- ${text}`;
};

export interface UpdateInput {
  readonly section?: string | undefined;
  readonly add?: ReadonlyArray<string> | undefined;
  readonly remove?: ReadonlyArray<string> | undefined;
}

/**
 * Applies an agent's edit: removed lines must exist; added lines go under `section` (a level-2
 * heading, created at the end when missing), or at the end. Returns the new text or why not.
 */
export function applyUpdate(text: string, input: UpdateInput): string {
  const add = (input.add ?? []).map((line) => line.trim()).filter((line) => line !== "");
  const remove = (input.remove ?? []).map((line) => line.trim()).filter((line) => line !== "");
  if (add.length === 0 && remove.length === 0) throw new Error("Nothing to add or remove.");
  let lines = text.split("\n");
  const missing: Array<string> = [];
  for (const target of remove) {
    const wanted = normalize(target);
    const index = lines.findIndex((line) => isContent(line) && normalize(line) === wanted);
    if (index < 0) missing.push(target);
    else lines.splice(index, 1);
  }
  if (missing.length > 0) {
    throw new Error(
      `These lines are not in personal memory, so nothing was changed: ${missing.join(" | ")}`,
    );
  }
  const existing = new Set(lines.filter(isContent).map(normalize));
  const fresh = add.map(bullet).filter((line) => !existing.has(normalize(line)));
  if (fresh.length > 0) {
    const heading = input.section?.trim().replace(/^#+\s*/, "") ?? "";
    if (heading === "") {
      lines = [...trimEnd(lines), ...fresh];
    } else {
      const at = lines.findIndex(
        (line) => /^##\s/.test(line) && line.replace(/^#+\s*/, "").trim() === heading,
      );
      if (at < 0) {
        lines = [
          ...trimEnd(lines),
          ...(lines.some(isContent) ? [""] : []),
          `## ${heading}`,
          ...fresh,
        ];
      } else {
        let end = at + 1;
        while (end < lines.length && !/^#{1,2}\s/.test(lines[end] ?? "")) end += 1;
        while (end > at + 1 && !isContent(lines[end - 1] ?? "")) end -= 1;
        lines.splice(end, 0, ...fresh);
      }
    }
  }
  const next = `${trimEnd(lines).join("\n")}\n`;
  if (next.length > HARD_LIMIT) {
    throw new Error(
      `Personal memory would exceed ${HARD_LIMIT} characters. Merge or remove lines first.`,
    );
  }
  return next;
}

function trimEnd(lines: ReadonlyArray<string>): Array<string> {
  const copy = [...lines];
  while (copy.length > 0 && !isContent(copy[copy.length - 1] ?? "")) copy.pop();
  return copy;
}

type Trigger = "user" | "daily";

/** Reserve space for each source so a long declaration cannot displace the other exclusion lists. */
export function exclusions(
  config: Pick<VibeBossConfig, "leadRules" | "members" | "perAgent" | "commonRules">,
  taste: ReadonlyArray<Pick<TasteEntry, "title" | "avoid" | "want">>,
): string {
  const common = (config.commonRules ?? "").slice(0, 8000);
  const declarations = Object.entries(config.perAgent)
    .filter(([, rules]) => rules.trim() !== "")
    .map(([target, rules]) => target + ": " + rules)
    .sort((a, b) => a.length - b.length);
  return [
    ["Lead rules", config.leadRules.slice(0, 8000)],
    [
      "Members",
      config.members
        .map((member) => JSON.stringify(member))
        .join("\n")
        .slice(0, 4800),
    ],
    ...(common ? [["Common rules", common]] : []),
    ["Agent declarations", declarations.join("\n").slice(0, 24000 - common.length)],
    [
      "Design preferences",
      taste
        .map(({ title, avoid, want }) => JSON.stringify({ title, avoid, want }))
        .join("\n")
        .slice(0, 3100),
    ],
  ]
    .map(([label, content]) => label + ":\n" + (content || "(none)"))
    .join("\n\n")
    .slice(0, 40000);
}

const Meta = Schema.Struct({
  lastTidyAt: Schema.optional(Schema.String),
  /** When the daily tidy last started, even if it then failed: each start can cost a model call. */
  lastAttemptAt: Schema.optional(Schema.String),
  /** created_at of the newest user message a generate or tidy has read. */
  watermark: Schema.optional(Schema.String),
});
type Meta = typeof Meta.Type;
const decodeMeta = Schema.decodeUnknownOption(Schema.fromJsonString(Meta));
const encodeMeta = Schema.encodeSync(Schema.fromJsonString(Meta));
const isVibeBossError = Schema.is(VibeBossError);

const files = Effect.gen(function* () {
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  const dir = path.join(stateDir, "vibeboss");
  return {
    dir,
    meta: path.join(dir, "personal-memory.meta.json"),
  };
});

const readText = Effect.fn("PersonalMemory.readText")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false)))) return "";
  return yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => ""));
});

const writeText = Effect.fn("PersonalMemory.writeText")(function* (file: string, text: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs
    .makeDirectory(path.dirname(file), { recursive: true })
    .pipe(
      Effect.andThen(fs.writeFileString(file, text)),
      Effect.mapError(fail("保存个人记忆记录失败")),
    );
});

const readMeta = Effect.fn("PersonalMemory.readMeta")(function* () {
  const raw = yield* readText((yield* files).meta);
  const decoded = decodeMeta(raw);
  return decoded._tag === "Some" ? decoded.value : ({} as Meta);
});

const writeMeta = Effect.fn("PersonalMemory.writeMeta")(function* (meta: Meta) {
  yield* writeText((yield* files).meta, `${encodeMeta(meta)}\n`);
});

// A failed sync may follow an already committed removal or model run. Complete that write
// before validating the same edit again or asking the model for another change list.
const resumeSync = Effect.fn("PersonalMemory.resumeSync")(function* (
  key: string,
  providers: Effect.Effect<ReadonlyArray<ServerProvider>>,
) {
  const dir = (yield* files).dir;
  const pending = yield* History.finish(dir, (yield* VibeBoss.readDraftRevisions).memory);
  if (pending?.key !== key) return false;
  const { externalFiles } = yield* VibeBoss.syncRuleFiles(yield* providers, false);
  if (pending.meta) yield* writeMeta(pending.meta);
  yield* History.synced(dir);
  return { externalFiles };
});

const commit = Effect.fn("PersonalMemory.commit")(function* (
  text: string,
  change: Change,
  providers: ReadonlyArray<ServerProvider>,
  sync: History.PendingSync,
  revision?: string,
) {
  const config = yield* VibeBoss.readConfig();
  const current = config.sharedRules ?? "";
  if (current === text) {
    if (change.author === "tidy" && sync.meta) yield* writeMeta(sync.meta);
    return;
  }
  yield* VibeBoss.persistConfig(
    { ...config, sharedRules: text },
    { memoryChange: change, sync, ...(revision ? { revision } : {}) },
  );
  return yield* resumeSync(sync.key, Effect.succeed(providers));
});

/** The Rules page's save: logs a hand edit of personal memory as the user's. */
export const saveUserConfig = Effect.fn("PersonalMemory.saveUserConfig")(function* (
  { patch, expectedVersion }: VibeBossSaveConfigInput,
  providers: ReadonlyArray<ServerProvider>,
) {
  const current = yield* VibeBoss.readConfig();
  if (configVersion(current) !== expectedVersion) {
    return yield* new VibeBossError({
      code: "config_conflict",
      detail: "配置已更新，请重新读取后保存。",
    });
  }
  const {
    sharedRules,
    commonRules,
    reviewModel,
    memoryApi,
    memoryAutoTidy,
    personalMemoryWriteMode,
    leadRulesWriteMode,
    perAgent,
    ...required
  } = patch;
  const declarations = new Map(Object.entries(current.perAgent));
  for (const [target, text] of Object.entries(perAgent ?? {})) {
    declarations.set(target, text ?? "");
  }
  const config = {
    ...current,
    ...required,
    perAgent: Object.fromEntries(declarations),
    commonRules: commonRules === null ? undefined : (commonRules ?? current.commonRules),
    sharedRules: sharedRules === null ? undefined : (sharedRules ?? current.sharedRules),
    reviewModel: reviewModel === null ? undefined : (reviewModel ?? current.reviewModel),
    memoryApi: memoryApi === null ? undefined : (memoryApi ?? current.memoryApi),
    personalMemoryWriteMode:
      personalMemoryWriteMode === null
        ? undefined
        : (personalMemoryWriteMode ?? current.personalMemoryWriteMode),
    leadRulesWriteMode:
      leadRulesWriteMode === null ? undefined : (leadRulesWriteMode ?? current.leadRulesWriteMode),
    memoryAutoTidy:
      memoryAutoTidy === null ? undefined : (memoryAutoTidy ?? current.memoryAutoTidy),
  };
  const noRuleEdits =
    patch.lead === undefined &&
    patch.members === undefined &&
    patch.leadRules === undefined &&
    patch.perAgent === undefined &&
    patch.commonRules === undefined;
  return yield* VibeBoss.saveConfig(config, providers, {
    preserveOnboardingPending:
      noRuleEdits && patch.leadRulesWriteMode === undefined && patch.reviewModel === undefined,
    settingsOnly: noRuleEdits && patch.sharedRules === undefined,
  });
}, serialized);

function updateSyncKey(threadId: string, input: UpdateInput) {
  return NodeCrypto.createHash("sha256")
    .update(JSON.stringify([threadId, input.section ?? "", input.add ?? [], input.remove ?? []]))
    .digest("hex");
}

/** An agent's edit through the tool; fails with a message the agent can act on. */
export const update = Effect.fn("PersonalMemory.update")(function* (
  input: UpdateInput,
  change: Change & { threadId: string },
  providers: ReadonlyArray<ServerProvider>,
) {
  const cfg = yield* VibeBoss.readConfig();
  const before = cfg.sharedRules ?? "";
  const syncKey = updateSyncKey(change.threadId, input);
  const resumed = yield* resumeSync(syncKey, Effect.succeed(providers));
  if (resumed) return { status: "saved" as const, characters: before.length, ...resumed };
  const next = yield* Effect.try({
    try: () => applyUpdate(before, input),
    catch: (cause) =>
      new VibeBossError({ detail: cause instanceof Error ? cause.message : String(cause) }),
  });
  if (cfg.personalMemoryWriteMode === "manual" && before.trim() !== next.trim()) {
    const draftId = NodeCrypto.randomUUID();
    const { baseVersion, rulesRevision } = yield* Drafts.read(change.threadId);
    const card = { status: "pending" as const, draftId, changes: Drafts.textChanges(before, next) };
    yield* Drafts.stage(
      change.threadId,
      {
        ...(baseVersion ? { baseVersion } : {}),
        ...(rulesRevision ? { rulesRevision } : {}),
        memory: {
          draftId,
          before,
          after: next,
          source: change.source,
          status: "pending",
          epoch: (yield* VibeBoss.readDraftRevisions).memory,
        },
      },
      card,
    );
    return card;
  }
  const synced = yield* commit(next, change, providers, { key: syncKey });
  return { status: "saved" as const, characters: next.length, ...synced };
}, serialized);

export const confirm = Effect.fn("PersonalMemory.confirm")(function* (
  threadId: string,
  draftId: string,
  providers: ReadonlyArray<ServerProvider>,
) {
  const session = yield* Drafts.read(threadId),
    saved = session.memory;
  if (!saved || saved.draftId !== draftId)
    return yield* new VibeBossError({ detail: "请使用本会话最新展示的个人记忆草稿。" });
  const cfg = yield* VibeBoss.readConfig(),
    current = cfg.sharedRules ?? "";
  const revision = (yield* VibeBoss.readDraftRevisions).memory;
  if (
    cfg.personalMemoryWriteMode !== "manual" ||
    (saved.epoch !== revision && !(saved.status !== "pending" && revision === draftId)) ||
    (current !== saved.before && !(saved.status !== "pending" && current === saved.after)) ||
    (saved.status === "saved" && current !== saved.after)
  )
    return yield* new VibeBossError({ detail: "个人记忆或写入模式已更新，请重新展示草稿。" });
  let externalFiles: readonly string[] = [];
  if (saved.status !== "saved") {
    // Persist intent before the config write so retries can finish an interrupted log or sync.
    yield* Drafts.save(threadId, { ...session, memory: { ...saved, status: "applying" } });
    if (current !== saved.after)
      yield* VibeBoss.persistConfig(
        { ...cfg, sharedRules: saved.after },
        {
          revision: draftId,
          memoryChange: { author: "agent", threadId, source: saved.source },
        },
      );
    yield* History.finish((yield* files).dir, (yield* VibeBoss.readDraftRevisions).memory);
    externalFiles = (yield* VibeBoss.syncRuleFiles(providers, false)).externalFiles;
    yield* Drafts.save(threadId, {
      ...session,
      memory: { ...saved, status: "saved" },
    });
  }
  return { status: "saved" as const, characters: saved.after.length, externalFiles };
}, serialized);

// One run at a time for the whole server; the page reads its progress.
let running: VibeBossPersonalMemoryRun | null = null;
let lastError: string | null = null;
let lastNotice: string | null = null;

interface PendingPreview {
  preview: NonNullable<VibeBossPersonalMemoryState["preview"]>;
  change: Change;
  watermark: string | undefined;
}

const previews = new Map<string, PendingPreview>();
function currentPreview(dir: string, revision: string) {
  const pending = previews.get(dir);
  if (pending && pending.preview.baseRevision !== revision) {
    previews.delete(dir);
    return undefined;
  }
  return pending;
}

const readState = Effect.fn("PersonalMemory.getState")(function* (
  input: typeof PersonalHistoryInput.Type,
) {
  const { dir } = yield* files;
  const revision = (yield* VibeBoss.readDraftRevisions).memory;
  yield* History.finish(dir, revision);
  const pending = currentPreview(dir, revision);
  const state: VibeBossPersonalMemoryState = {
    revision,
    ...(pending ? { preview: pending.preview } : {}),
    log: yield* History.list(dir, input.limit ?? LOG_SHOWN),
    ...(input.previewEntryId
      ? {
          restorePreview: historyChanges(
            (yield* VibeBoss.readConfig()).sharedRules ?? "",
            yield* History.body(dir, input.previewEntryId),
          ),
        }
      : {}),
    lastTidyAt: (yield* readMeta()).lastTidyAt ?? null,
    running,
    lastError,
    lastNotice,
  };
  return state;
});

export const getState = (input: typeof PersonalHistoryInput.Type = {}) =>
  serialized(readState(input));

export const resolvePreview = Effect.fn("PersonalMemory.resolvePreview")(function* (
  { previewId, expectedRevision, action }: typeof VibeBossPersonalMemoryResolvePreviewInput.Type,
  providers: RunDeps["providers"],
) {
  const { dir } = yield* files;
  const revision = (yield* VibeBoss.readDraftRevisions).memory;
  const pending = currentPreview(dir, revision);
  // A retry after a persisted write only has to finish the matching rule-file sync.
  if (action === "apply" && revision === previewId && (yield* resumeSync("generate", providers))) {
    return yield* readState({});
  }
  if (!pending || pending.preview.id !== previewId || revision !== expectedRevision) {
    return yield* new VibeBossError({
      code: "config_conflict",
      detail: "个人记忆或预览已更新，请重新生成。",
    });
  }
  const { preview, change, watermark } = pending;
  if (action === "apply") {
    yield* commit(
      preview.text,
      change,
      yield* providers,
      {
        key: "generate",
        meta: {
          lastTidyAt: DateTime.formatIso(yield* DateTime.now),
          ...(watermark === undefined ? {} : { watermark }),
        },
      },
      preview.id,
    );
  } else {
    const config = yield* VibeBoss.readConfig();
    if (config.sharedRules?.trim() && watermark !== undefined) {
      yield* writeMeta({ ...(yield* readMeta()), watermark });
    }
  }
  previews.delete(dir);
  return yield* readState({});
}, serialized);

export const restore = Effect.fn("PersonalMemory.restore")(function* (
  { entryId, expectedRevision }: typeof PersonalRestoreInput.Type,
  providers: ReadonlyArray<ServerProvider>,
) {
  const dir = (yield* files).dir;
  const revision = (yield* VibeBoss.readDraftRevisions).memory;
  yield* History.finish(dir, revision);
  const receipt = restoreRevision(expectedRevision, entryId);
  if (revision !== receipt) {
    if (revision !== expectedRevision)
      return yield* new VibeBossError({
        code: "config_conflict",
        detail: "个人记忆已更新，请刷新版本记录。",
      });
    const target = yield* History.body(dir, entryId);
    yield* VibeBoss.persistConfig(
      { ...(yield* VibeBoss.readConfig()), sharedRules: target },
      {
        revision: receipt,
        memoryChange: { author: "user", source: "", action: "restore", restoredFromId: entryId },
      },
    );
  }
  const { pendingFiles, externalFiles } = yield* VibeBoss.syncRuleFiles(providers, true);
  return { revision: receipt, pendingFiles, ...(externalFiles.length ? { externalFiles } : {}) };
}, serialized);

interface MessageRow {
  readonly threadId: string;
  readonly title: string | null;
  readonly createdAt: string;
  readonly text: string | null;
}

/** The user's own messages in every conversation, oldest first; only newer ones when `since`. */
export const readMessages = (sql: SqlClient.SqlClient, since: string | undefined) =>
  sql<MessageRow>`
    SELECT m.thread_id AS threadId, t.title AS title, m.created_at AS createdAt,
      json_extract(m.payload_json, '$.text') AS text
    FROM orchestration_v2_projection_messages AS m
    JOIN orchestration_v2_projection_threads AS t ON t.thread_id = m.thread_id
    WHERE ${ownerMessageFilter(sql)} ${since === undefined ? sql`` : sql`AND m.created_at > ${since}`}
    ORDER BY m.created_at`.pipe(
    Effect.map((rows) =>
      rows.flatMap((row): Array<Facts.ConversationMessage> =>
        typeof row.text === "string"
          ? [
              {
                threadId: row.threadId,
                title: row.title ?? "",
                createdAt: row.createdAt,
                text: row.text,
              },
            ]
          : [],
      ),
    ),
    Effect.mapError(fail("读取历史对话失败")),
  );

/** Conversations with new messages from the user since the last run, for the daily tidy. */
const newConversationCount = Effect.fn("PersonalMemory.newConversationCount")(function* (
  sql: SqlClient.SqlClient,
) {
  const meta = yield* readMeta();
  const messages = yield* readMessages(sql, meta.watermark);
  return new Set(
    messages.filter((item) => Facts.cleanMessage(item.text) !== null).map((item) => item.threadId),
  ).size;
});

// Match the history's trimmed lines but retain the user's spacing and order.
const protectedLines = Effect.gen(function* () {
  const dir = (yield* files).dir;
  yield* History.finish(dir, (yield* VibeBoss.readDraftRevisions).memory);
  const handwritten = new Set(
    (yield* History.readLog(dir))
      .filter((entry) => entry.author === "user" && !entry.action)
      .flatMap((entry) => entry.added),
  );
  return ((yield* VibeBoss.readConfig()).sharedRules ?? "")
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith("#") && handwritten.has(line.trim()));
}).pipe(serialized);

export interface RunDeps {
  readonly ask: Ask;
  readonly modelLabel: string;
  readonly sql: SqlClient.SqlClient;
  readonly providers: Effect.Effect<ReadonlyArray<ServerProvider>>;
}

const runOnce = Effect.fn("PersonalMemory.runOnce")(function* (
  mode: VibeBossPersonalMemoryRunMode,
  deps: RunDeps,
  startedAt: string,
) {
  if (yield* serialized(resumeSync(mode, deps.providers))) return;
  const meta = yield* readMeta();
  // Every message costs a model read, so only a first profile starts from the whole history.
  const first = mode === "generate" && !(yield* VibeBoss.readConfig()).sharedRules?.trim();
  const messages = yield* readMessages(deps.sql, first ? undefined : meta.watermark);
  const revision = (yield* VibeBoss.readDraftRevisions).memory;
  const batches = Facts.batchMessages(messages);
  const conversations = new Set(
    messages.filter((item) => Facts.cleanMessage(item.text) !== null).map((item) => item.threadId),
  ).size;
  running = { mode, phase: "reading", done: 0, total: batches.length, conversations, startedAt };
  const observations: Facts.Observation[] = [];
  for (const batch of batches) {
    const answer = yield* deps.ask(Facts.extractPrompt(batch));
    const parsed = Facts.parseCandidates(answer, batch);
    if (!Array.isArray(parsed)) return yield* new VibeBossError({ detail: parsed.error });
    observations.push(...parsed);
    if (running !== null) running = { ...running, done: running.done + 1 };
  }
  if (running !== null) running = { ...running, phase: "merging" };
  const config = yield* VibeBoss.readConfig();
  const current = config.sharedRules ?? "";
  const taste = yield* TasteStore.entries(deps.sql).pipe(Effect.mapError(fail("读取避坑记忆失败")));
  const excluded = exclusions(config, taste.filter(TasteStore.isActive));
  const candidates = Facts.qualify(observations);
  const input = {
    current,
    protectedLines: mode === "generate" ? yield* protectedLines : [],
    candidates,
    exclusions: excluded,
  };
  const doc =
    candidates.length === 0
      ? null
      : mode === "generate"
        ? Facts.parseMergeAnswer(yield* deps.ask(Facts.mergePrompt(input)), input, HARD_LIMIT)
        : Tidy.applyTidyAnswer(yield* deps.ask(Tidy.tidyPrompt(input)), input, HARD_LIMIT);
  const latest = messages.at(-1)?.createdAt;
  // Regenerating after a conversation was deleted must not rewind the next tidy.
  const newest = !latest || (meta.watermark && meta.watermark > latest) ? meta.watermark : latest;
  if (doc !== null && "error" in doc) return yield* new VibeBossError({ detail: doc.error });
  yield* serialized(
    Effect.gen(function* () {
      if (
        ((yield* VibeBoss.readConfig()).sharedRules ?? "") !== current ||
        (yield* VibeBoss.readDraftRevisions).memory !== revision
      )
        return yield* new VibeBossError({ detail: "个人记忆已更新，请重新整理。" });
      // An empty profile keeps its messages for the next first build.
      const markRead =
        newest === undefined || (mode === "generate" && !current.trim())
          ? Effect.void
          : writeMeta({
              ...meta,
              lastTidyAt: DateTime.formatIso(yield* DateTime.now),
              watermark: newest,
            });
      if (doc === null) {
        lastNotice = current.trim()
          ? "未发现符合条件的个人事实，已保留原文。"
          : "未发现符合条件的个人事实。";
        return yield* markRead;
      }
      const change = { author: mode, source: deps.modelLabel, conversations };
      if (mode === "generate") {
        if (doc.text.trim() === current.trim()) return yield* markRead;
        previews.set((yield* files).dir, {
          preview: { id: NodeCrypto.randomUUID(), baseRevision: revision, ...doc },
          change,
          watermark: newest,
        });
        return;
      }
      yield* commit(doc.text, change, yield* deps.providers, {
        key: mode,
        meta: {
          lastTidyAt: DateTime.formatIso(yield* DateTime.now),
          ...(newest === undefined ? {} : { watermark: newest }),
        },
      });
    }),
  );
});

/** Starts a generate or tidy in the background; fails when one is already running. */
export const start = Effect.fn("PersonalMemory.start")(function* (
  mode: VibeBossPersonalMemoryRunMode,
  trigger: Trigger,
  deps: RunDeps,
) {
  if (running !== null) return yield* new VibeBossError({ detail: "个人记忆正在整理中" });
  if (currentPreview((yield* files).dir, (yield* VibeBoss.readDraftRevisions).memory)) {
    if (trigger === "daily") return yield* readState({});
    return yield* new VibeBossError({ detail: "请先写入或放弃当前预览。" });
  }
  const startedAt = DateTime.formatIso(yield* DateTime.now);
  running = { mode, phase: "reading", done: 0, total: 0, conversations: 0, startedAt };
  lastError = null;
  lastNotice = null;
  const context = yield* Effect.context<
    FileSystem.FileSystem | Path.Path | ServerConfig.ServerConfig
  >();
  const attempt =
    trigger === "daily"
      ? Effect.flatMap(readMeta(), (meta) => writeMeta({ ...meta, lastAttemptAt: startedAt }))
      : Effect.void;
  yield* attempt.pipe(
    Effect.andThen(runOnce(mode, deps, startedAt)),
    Effect.catchCause((cause) =>
      Effect.sync(() => {
        const error = cause.reasons.find((reason) => reason._tag === "Fail");
        lastError =
          error !== undefined && error._tag === "Fail" && isVibeBossError(error.error)
            ? error.error.detail
            : "整理失败";
      }).pipe(Effect.andThen(Effect.logWarning("personal memory run failed", { mode, cause }))),
    ),
    Effect.ensuring(Effect.sync(() => (running = null))),
    Effect.provideContext(context),
    Effect.forkDetach,
  );
  return yield* readState({});
}, serialized);

/** Whether the daily tidy should run now. */
export const tidyDue = Effect.fn("PersonalMemory.tidyDue")(function* (sql: SqlClient.SqlClient) {
  if (running !== null) return false;
  const config = yield* VibeBoss.readConfig();
  if (config.memoryAutoTidy !== true || config.memoryApi === undefined) return false;
  if ((config.sharedRules ?? "").trim() === "") return false;
  if (
    previews.get((yield* files).dir)?.preview.baseRevision ===
    (yield* VibeBoss.readDraftRevisions).memory
  )
    return false;
  const { lastTidyAt, lastAttemptAt } = yield* readMeta();
  const now = DateTime.toEpochMillis(yield* DateTime.now);
  for (const at of [lastTidyAt, lastAttemptAt]) {
    if (at !== undefined && (now - Date.parse(at)) / 3_600_000 < TIDY_HOURS) return false;
  }
  return (yield* newConversationCount(sql)) >= TIDY_MIN_CONVERSATIONS;
});
