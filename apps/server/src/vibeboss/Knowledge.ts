// VibeBoss: the knowledge base is one plain folder. Files keep their own formats; VibeBoss adds an
// index agents read first and a hidden record of what the organizer did, so every run can be undone.
import * as NodeOS from "node:os";

import {
  VIBE_BOSS_KNOWLEDGE_CACHE_MS,
  VIBE_BOSS_KNOWLEDGE_PAGE_SIZE,
  type VibeBossKnowledgeConfig,
  VibeBossKnowledgeConfig as VibeBossKnowledgeConfigSchema,
  type VibeBossKnowledgeDoc,
  type VibeBossKnowledgeListInput,
  type VibeBossKnowledgeListResult,
  VibeBossKnowledgeLogEntry,
  type VibeBossKnowledgeOrganizeResult,
  type VibeBossKnowledgeState,
  type VibeBossKnowledgeSummary,
  pageKnowledgeDocuments,
  VibeBossError,
  type VibeBossReviewModel,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import { type ScannedFile, fileInfo, fileStamp, scanInventory } from "./knowledge/Inventory.ts";
import { ORGANIZE_BATCH_SIZE, summarize } from "./knowledge/Presentation.ts";
import { includeTopics, stageUpload } from "./knowledge/TopicCatalog.ts";
import { refreshIndex } from "./knowledge/GeneratedJournal.ts";
import {
  DEFAULT_CATEGORIES,
  docType,
  EXCERPT_CHARS,
  extensionOf,
  INDEX_FILE,
  inGeneratedDirectory,
  type OrganizeInput,
  organizedPath,
  organizePrompt,
  type OrganizePlan,
  parseOrganizeAnswer,
  renderIndex,
  uniquePath,
} from "./KnowledgeNaming.ts";

const STORE_DIR = ".vibeboss";
const STORE_FILE = "knowledge.json";
const FEISHU_LOG_FILE = "feishu-sync.jsonl";
const FEISHU_TASK_FILE = "feishu-sync-task.md";
const FEISHU_ROOT_FILE = "feishu-root.json";
const BATCH = 6;
const MAX_LOG = 50;

const fail = (detail: string) => (cause: unknown) => new VibeBossError({ detail, cause });

const DocRecord = Schema.Struct({
  originalPath: Schema.String,
  category: Schema.String,
  group: Schema.String,
  topic: Schema.String,
  version: Schema.String,
  date: Schema.String,
  audience: Schema.String,
  summary: Schema.String,
});
type DocRecord = typeof DocRecord.Type;

const Store = Schema.Struct({
  version: Schema.Literal(1),
  docs: Schema.Record(Schema.String, DocRecord),
  held: Schema.Array(Schema.String),
  continueAfter: Schema.optional(Schema.String),
  log: Schema.Array(VibeBossKnowledgeLogEntry),
});
type Store = typeof Store.Type;

const EMPTY_STORE: Store = { version: 1, docs: {}, held: [], log: [] };
const EMPTY_CONFIG: VibeBossKnowledgeConfig = { version: 1, folder: null };

const decodeConfig = Schema.decodeUnknownOption(
  Schema.fromJsonString(VibeBossKnowledgeConfigSchema),
);
const encodeConfig = Schema.encodeEffect(Schema.fromJsonString(VibeBossKnowledgeConfigSchema));
const decodeStore = Schema.decodeUnknownOption(Schema.fromJsonString(Store));
const encodeStore = Schema.encodeEffect(Schema.fromJsonString(Store));

const resolvePaths = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  return {
    configPath: path.join(config.stateDir, "vibeboss", "knowledge.json"),
    defaultFolder: path.join(NodeOS.homedir(), "KevinHarness", "Knowledge"),
  };
});

const readText = Effect.fn("VibeBossKnowledge.readText")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => null));
});

const writeText = Effect.fn("VibeBossKnowledge.writeText")(function* (file: string, text: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs
    .makeDirectory(path.dirname(file), { recursive: true })
    .pipe(
      Effect.andThen(fs.writeFileString(file, text)),
      Effect.mapError(fail(`写入 ${file} 失败`)),
    );
});

// A missing record is normal for a new folder. A failed read must never clear existing records.
function cachedRecord<A>(empty: A, decode: (raw: string) => A | undefined) {
  const latest = new WeakMap<
    FileSystem.FileSystem,
    { name: string; stamp: string; data: A; at: number }
  >();
  return Effect.fn("VibeBossKnowledge.cachedRecord")(function* (name: string, fresh = false) {
    const fs = yield* FileSystem.FileSystem;
    const info = yield* fileInfo(name).pipe(Effect.result);
    if (info._tag === "Failure") {
      latest.delete(fs);
      return { data: empty, complete: info.failure === "missing" };
    }
    if (!info.success.isFile()) return { data: empty, complete: false };
    const stamp = fileStamp(info.success);
    const at = yield* Clock.currentTimeMillis;
    const saved = latest.get(fs);
    if (
      !fresh &&
      saved?.name === name &&
      saved.stamp === stamp &&
      at - saved.at < VIBE_BOSS_KNOWLEDGE_CACHE_MS
    )
      return { data: saved.data, complete: true };
    const raw = yield* readText(name);
    const data = raw === null ? undefined : decode(raw);
    if (data === undefined) {
      latest.delete(fs);
      return { data: empty, complete: false };
    }
    latest.set(fs, { name, stamp, data, at });
    return { data, complete: true };
  });
}

const configRecord = cachedRecord(EMPTY_CONFIG, (raw) => Option.getOrUndefined(decodeConfig(raw)));

const loadConfig = Effect.fn("VibeBossKnowledge.loadConfig")(function* (
  name: string,
  fresh = true,
) {
  const record = yield* configRecord(name, fresh);
  if (record.complete) return record.data;
  // Existing installations can symlink the settings file outside the state directory.
  const raw = yield* readText(name);
  return raw === null ? EMPTY_CONFIG : Option.getOrElse(decodeConfig(raw), () => EMPTY_CONFIG);
});

function cachedSidecar<A>(file: string, empty: A, decode: (raw: string) => A | undefined) {
  const read = cachedRecord(empty, decode);
  return Effect.fn("VibeBossKnowledge.cachedSidecar")(function* (folder: string, fresh = false) {
    const path = yield* Path.Path;
    return yield* read(path.join(folder, STORE_DIR, file), fresh);
  });
}

const loadStore = cachedSidecar(STORE_FILE, EMPTY_STORE, (raw) =>
  Option.getOrUndefined(decodeStore(raw)),
);

// The agent doing the upload appends one line per file; lines it gets wrong are ignored.
const FeishuRecord = Schema.Struct({
  path: Schema.String,
  url: Schema.String,
  at: Schema.String,
  /** Feishu's own id of the uploaded copy, so the next sync updates it instead of adding another. */
  token: Schema.optional(Schema.String),
});
type FeishuRecord = typeof FeishuRecord.Type;
const decodeFeishuRecord = Schema.decodeUnknownOption(Schema.fromJsonString(FeishuRecord));

/** The latest upload of each file, by path. */
const loadFeishuRecords = cachedSidecar(FEISHU_LOG_FILE, new Map<string, FeishuRecord>(), (raw) => {
  const records = new Map<string, FeishuRecord>();
  for (const line of raw.split("\n")) {
    const record = line.trim() === "" ? Option.none() : decodeFeishuRecord(line);
    if (Option.isSome(record)) {
      records.delete(record.value.path);
      records.set(record.value.path, record.value);
    }
  }
  return records;
});

/**
 * A file the organizer moved keeps its Feishu copy: the record is repeated under the new path.
 * Lines are only ever appended, like the agent's own.
 */
const carryFeishuRecords = Effect.fn("VibeBossKnowledge.carryFeishuRecords")(function* (
  folder: string,
  moves: ReadonlyArray<{ readonly from: string; readonly to: string }>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { data: records } = yield* loadFeishuRecords(folder);
  const lines = moves.flatMap((move) => {
    const record = records.get(move.from);
    return record === undefined ? [] : [JSON.stringify({ ...record, path: move.to })];
  });
  if (lines.length === 0) return;
  const file = path.join(folder, STORE_DIR, FEISHU_LOG_FILE);
  const before = (yield* readText(file)) ?? "";
  yield* fs
    .writeFileString(file, `${before.replace(/\n*$/, "\n")}${lines.join("\n")}\n`)
    .pipe(Effect.ignore);
});

function toDoc(
  file: ScannedFile,
  store: Store,
  uploads: ReadonlyMap<string, FeishuRecord>,
  held: ReadonlySet<string>,
): VibeBossKnowledgeDoc {
  const record = store.docs[file.path];
  const upload = uploads.get(file.path);
  const name = file.path.slice(file.path.lastIndexOf("/") + 1);
  const uploadedAt = upload === undefined ? Number.NaN : Date.parse(upload.at);
  const base = {
    path: file.path,
    name,
    type: docType(name),
    size: file.size,
    modifiedAt: file.modifiedAt,
    feishu:
      upload === undefined || Number.isNaN(uploadedAt)
        ? ("none" as const)
        : uploadedAt >= Date.parse(file.modifiedAt)
          ? ("synced" as const)
          : ("changed" as const),
    feishuUrl: upload?.url ?? null,
  };
  if (record === undefined) {
    return {
      ...base,
      organized: false,
      held: held.has(file.path),
      category: "",
      group: "",
      topic: "",
      version: "",
      date: "",
      audience: "",
      summary: "",
      originalName: name,
    };
  }
  return {
    ...base,
    organized: true,
    held: false,
    category: record.category,
    group: record.group,
    topic: record.topic,
    version: record.version,
    date: record.date,
    audience: record.audience,
    summary: record.summary,
    originalName: record.originalPath.slice(record.originalPath.lastIndexOf("/") + 1),
  };
}

/** Drops records of files that were renamed or removed outside VibeBoss. */
function pruneStore(store: Store, files: ReadonlyArray<ScannedFile>): Store {
  const present = new Set(files.map((file) => file.path));
  return {
    ...store,
    docs: Object.fromEntries(Object.entries(store.docs).filter(([key]) => present.has(key))),
    held: store.held.filter((key) => present.has(key)),
  };
}

const catalogs = new WeakMap<
  ReadonlyArray<ScannedFile>,
  {
    stored: Store;
    uploads: ReadonlyMap<string, FeishuRecord>;
    docs: ReadonlyArray<VibeBossKnowledgeDoc>;
    categories: ReadonlyArray<string>;
  }
>();

const buildState = Effect.fn("VibeBossKnowledge.buildState")(function* (
  config: VibeBossKnowledgeConfig,
  defaultFolder: string,
  force = true,
) {
  const path = yield* Path.Path;
  if (config.folder === null) {
    const state: VibeBossKnowledgeState = {
      config,
      defaultFolder,
      categories: [...DEFAULT_CATEGORIES],
      docs: [],
      log: [],
      indexPath: null,
      scanStatus: "complete",
    };
    return { state, store: EMPTY_STORE, files: [] as ReadonlyArray<ScannedFile>, reused: false };
  }
  const [{ files, status: scanned, reused }, records, sync] = yield* Effect.all(
    [
      scanInventory(config.folder, force),
      loadStore(config.folder, force),
      loadFeishuRecords(config.folder, force),
    ],
    { concurrency: 3 },
  );
  const status =
    scanned === "complete" && (!records.complete || !sync.complete) ? "partial" : scanned;
  const stored = records.data;
  const store = status === "complete" && force ? pruneStore(stored, files) : stored;
  const uploads = sync.data;
  let catalog = catalogs.get(files);
  if (!catalog || catalog.stored !== stored || catalog.uploads !== uploads) {
    const held = new Set(store.held);
    const docs = files.map((file) => toDoc(file, store, uploads, held));
    const categories = new Set(DEFAULT_CATEGORIES);
    for (const doc of docs) if (doc.organized) categories.add(doc.category);
    catalog = { stored, uploads, docs, categories: [...categories] };
    catalogs.set(files, catalog);
  }
  const state: VibeBossKnowledgeState = {
    config,
    defaultFolder,
    categories: catalog.categories,
    docs: catalog.docs,
    log: store.log,
    indexPath: path.join(config.folder, INDEX_FILE),
    scanStatus: status,
  };
  return { state, store, files, reused };
});

const persist = Effect.fn("VibeBossKnowledge.persist")(function* (
  folder: string,
  store: Store,
  docs: ReadonlyArray<VibeBossKnowledgeDoc>,
) {
  const path = yield* Path.Path;
  const json = yield* encodeStore(store).pipe(Effect.mapError(fail("保存整理记录失败")));
  yield* writeText(path.join(folder, STORE_DIR, STORE_FILE), `${json}\n`);
  yield* writeText(path.join(folder, INDEX_FILE), renderIndex(docs));
});

/** The knowledge folder, or null until one is set. */
export const readFolder = Effect.fn("VibeBossKnowledge.readFolder")(function* () {
  const paths = yield* resolvePaths;
  return (yield* loadConfig(paths.configPath, false)).folder;
});

export const getIndexSnapshot = Effect.fn("VibeBossKnowledge.getIndexSnapshot")(function* (
  force = false,
) {
  const paths = yield* resolvePaths;
  const config = yield* loadConfig(paths.configPath, force);
  return yield* buildState(config, paths.defaultFolder, force);
});

export const getDocumentMetadata = Effect.fn("VibeBossKnowledge.getDocumentMetadata")(function* (
  folder: string,
  file: ScannedFile,
) {
  const { data: store } = yield* loadStore(folder);
  const record = store.docs[file.path];
  return record === undefined ? "" : documentIndexSummary(record);
});

export function documentIndexSummary(
  doc: Pick<DocRecord, "topic" | "version" | "audience" | "summary">,
) {
  return [doc.topic, doc.version, doc.audience, doc.summary]
    .filter((part) => part !== "")
    .join(" ");
}

const displayed = Effect.fn("VibeBossKnowledge.displayed")(function* (
  state: VibeBossKnowledgeState,
  fresh = false,
) {
  const folder = state.config.folder;
  if (!folder) return state;
  const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
  if (Option.isNone(sql)) return state;
  if (fresh && state.scanStatus === "complete") {
    const refreshed = yield* refreshIndex(folder).pipe(
      Effect.provideService(SqlClient.SqlClient, sql.value),
      Effect.result,
    );
    if (refreshed._tag === "Failure") return { ...state, scanStatus: "partial" as const };
  }
  return (yield* includeTopics(state, (yield* loadFeishuRecords(folder)).data)).state;
});

const responseState = Effect.fn("VibeBossKnowledge.responseState")(function* (
  originals: VibeBossKnowledgeState,
  paged: boolean,
  mode: "summary" | "firstPage" = "summary",
  fresh = false,
) {
  const state = yield* displayed(originals, fresh);
  if (!paged) return state;
  const summary: VibeBossKnowledgeSummary = summarize(state, yield* Clock.currentTimeMillis);
  const docs = mode === "firstPage" ? state.docs.slice(0, VIBE_BOSS_KNOWLEDGE_PAGE_SIZE) : [];
  return { ...state, docs, summary };
});

export const getState = Effect.fn("VibeBossKnowledge.getState")(function* (
  paged = false,
  fresh = false,
) {
  const { state } = yield* getIndexSnapshot(!paged || fresh);
  return yield* responseState(state, paged, "firstPage", fresh);
});

export const listDocuments = Effect.fn("VibeBossKnowledge.listDocuments")(function* (
  input: VibeBossKnowledgeListInput,
): Effect.fn.Return<
  VibeBossKnowledgeListResult,
  never,
  FileSystem.FileSystem | Path.Path | ServerConfig.ServerConfig
> {
  const state = yield* displayed((yield* getIndexSnapshot()).state);
  const summary = summarize(state, yield* Clock.currentTimeMillis);
  return pageKnowledgeDocuments({ ...state, summary }, input);
});

// A switched folder wakes suspended conversation work without polling the config file.
export let configRevision = 0;
export const saveConfig = Effect.fn("VibeBossKnowledge.saveConfig")(function* (
  input: VibeBossKnowledgeConfig,
  paged = false,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const paths = yield* resolvePaths;
  const folder = input.folder === null ? null : input.folder.trim();
  if (folder !== null && !path.isAbsolute(folder)) {
    return yield* new VibeBossError({ detail: "知识库位置要填完整路径。" });
  }
  const config: VibeBossKnowledgeConfig = { ...input, folder };
  if (folder !== null) {
    yield* fs
      .makeDirectory(folder, { recursive: true })
      .pipe(Effect.mapError(fail(`创建 ${folder} 失败`)));
  }
  const json = yield* encodeConfig(config).pipe(Effect.mapError(fail("保存配置失败")));
  yield* writeText(paths.configPath, `${json}\n`);
  configRevision++;
  const built = yield* buildState(config, paths.defaultFolder);
  if (folder !== null && built.state.scanStatus === "complete") {
    yield* persist(folder, built.store, built.state.docs);
  }
  return yield* responseState(built.state, paged, "summary", true);
});

export const KNOWLEDGE_MODEL_TIMEOUT = "10 minutes";
export type KnowledgeGenerate = (
  prompt: string,
  model: VibeBossReviewModel | undefined,
  responseTimeout: typeof KNOWLEDGE_MODEL_TIMEOUT,
) => Effect.Effect<string, object>;

export type KnowledgeExtract = (file: string, extension: string) => Effect.Effect<string>;

/** Names and files what is still unorganized. Each run is one log entry that `undo` can reverse. */
export const organize = Effect.fn("VibeBossKnowledge.organize")(function* (
  includeHeld: boolean,
  generate: KnowledgeGenerate | null,
  extract: KnowledgeExtract,
  paged = false,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const paths = yield* resolvePaths;
  const config = yield* loadConfig(paths.configPath);
  const before = yield* buildState(config, paths.defaultFolder);
  const folder = config.folder;
  const eligible = before.state.docs.filter((doc) => !doc.organized && (includeHeld || !doc.held));
  const cursor = before.store.continueAfter;
  const start = cursor
    ? Math.max(
        0,
        eligible.findIndex((doc) => doc.path.localeCompare(cursor) > 0),
      )
    : 0;
  const pending = eligible.slice(start, start + ORGANIZE_BATCH_SIZE);
  const remaining = eligible.length - start - pending.length;
  const done = (state: VibeBossKnowledgeState, organized: number, modelError: string | null) =>
    responseState(state, paged).pipe(
      Effect.map((state): VibeBossKnowledgeOrganizeResult => ({ state, organized, modelError })),
    );
  if (folder === null) return yield* done(before.state, 0, null);
  if (before.state.scanStatus !== "complete") {
    return yield* done(before.state, 0, "文件清单未能完整读取，刷新后可重新整理。");
  }
  if (pending.length === 0) return yield* done(before.state, 0, null);
  if (generate === null) {
    return yield* done(before.state, 0, "没有可用的小模型，文件留在“待整理”。");
  }
  const absolute = (relative: string) => path.join(folder, ...relative.split("/"));
  const now = DateTime.formatIso(yield* DateTime.now);

  const organizedDocs = before.state.docs.filter((doc) => doc.organized);
  const topics = new Set(organizedDocs.map((doc) => doc.topic));
  const groups = new Set(
    organizedDocs.filter((doc) => doc.group !== "").map((doc) => `${doc.category}/${doc.group}`),
  );
  const plans: Array<OrganizePlan> = [];
  let failedBatches = 0;
  for (let offset = 0; offset < pending.length; offset += BATCH) {
    const inputs: Array<OrganizeInput> = [];
    for (const doc of pending.slice(offset, offset + BATCH)) {
      const excerpt = yield* extract(absolute(doc.path), extensionOf(doc.name));
      inputs.push({
        file: doc.path,
        modifiedDate: (doc.modifiedAt || now).slice(0, 10),
        excerpt: excerpt.slice(0, EXCERPT_CHARS),
      });
    }
    const answer = yield* generate(
      organizePrompt(inputs, {
        categories: before.state.categories,
        groups: [...groups],
        topics: [...topics],
      }),
      config.organizerModel,
      KNOWLEDGE_MODEL_TIMEOUT,
    ).pipe(Effect.result);
    if (answer._tag === "Failure") {
      failedBatches++;
      continue;
    }
    for (const plan of parseOrganizeAnswer(answer.success, inputs, before.state.categories)) {
      plans.push(plan);
      topics.add(plan.topic);
      if (plan.group !== "") groups.add(`${plan.category}/${plan.group}`);
    }
  }

  const taken = new Set(before.state.docs.map((doc) => doc.path));
  const docs = { ...before.store.docs };
  const moves: Array<{ from: string; to: string }> = [];
  for (const plan of plans) {
    const fileName = plan.file.slice(plan.file.lastIndexOf("/") + 1);
    const target = uniquePath(organizedPath(plan, extensionOf(fileName)), taken);
    const moved = yield* fs.makeDirectory(path.dirname(absolute(target)), { recursive: true }).pipe(
      Effect.andThen(fs.rename(absolute(plan.file), absolute(target))),
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    if (!moved) continue;
    taken.delete(plan.file);
    taken.add(target);
    docs[target] = {
      originalPath: plan.file,
      category: plan.category,
      group: plan.group,
      topic: plan.topic,
      version: plan.version,
      date: plan.date,
      audience: plan.audience,
      summary: plan.summary,
    };
    moves.push({ from: plan.file, to: target });
  }

  const movedFrom = new Set(moves.map((move) => move.from));
  const store: Store = {
    version: 1,
    docs,
    held: before.store.held.filter((key) => !movedFrom.has(key)),
    ...(remaining > 0 ? { continueAfter: pending.at(-1)!.path } : {}),
    log:
      moves.length === 0
        ? before.store.log
        : [{ id: now, at: now, moves, undone: false }, ...before.store.log].slice(0, MAX_LOG),
  };
  const json = yield* encodeStore(store).pipe(Effect.mapError(fail("保存整理记录失败")));
  yield* writeText(path.join(folder, STORE_DIR, STORE_FILE), `${json}\n`);
  yield* carryFeishuRecords(folder, moves);
  const after = yield* buildState(config, paths.defaultFolder);
  if (after.state.scanStatus === "complete") yield* persist(folder, after.store, after.state.docs);
  const left = pending.length - moves.length;
  const notice =
    failedBatches > 0
      ? `小模型未能完成本批整理，${left} 个文件留在“待整理”。`
      : `本批有 ${left} 个文件未能命名或移动，留在“待整理”。`;
  return yield* done(
    after.state,
    moves.length,
    left === 0
      ? null
      : notice +
          (remaining > 0 ? `另有 ${remaining} 个文件尚未尝试，再次整理将从下一批开始。` : ""),
  );
});

/** Removes `dir` and its parents up to the knowledge folder, stopping at the first that has anything in it. */
const removeEmptyFolders = Effect.fn("VibeBossKnowledge.removeEmptyFolders")(function* (
  folder: string,
  dir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let current = dir;
  while (current !== folder && current.startsWith(folder)) {
    const names = yield* fs.readDirectory(current).pipe(Effect.orElseSucceed(() => [""]));
    if (names.some((name) => name !== ".DS_Store")) return;
    yield* fs.remove(current, { recursive: true }).pipe(Effect.ignore);
    current = path.dirname(current);
  }
});

/** Puts every file of one organizer run back where it was, under its old name. */
export const undo = Effect.fn("VibeBossKnowledge.undo")(function* (logId: string, paged = false) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const paths = yield* resolvePaths;
  const config = yield* loadConfig(paths.configPath);
  const before = yield* buildState(config, paths.defaultFolder);
  const folder = config.folder;
  const entry = before.store.log.find((item) => item.id === logId);
  if (folder === null || entry === undefined || entry.undone) {
    return yield* responseState(before.state, paged);
  }
  if (before.state.scanStatus !== "complete") {
    return yield* new VibeBossError({ detail: "文件清单未能完整读取，刷新后可重新撤销。" });
  }
  const absolute = (relative: string) => path.join(folder, ...relative.split("/"));
  const docs = { ...before.store.docs };
  const held = new Set(before.store.held);
  const restoredMoves: Array<{ from: string; to: string }> = [];
  for (const move of entry.moves.toReversed()) {
    if (inGeneratedDirectory(move.from) || inGeneratedDirectory(move.to)) continue;
    const record = docs[move.to];
    if (record === undefined) continue;
    const taken = yield* fs.exists(absolute(move.from)).pipe(Effect.orElseSucceed(() => true));
    if (taken) continue;
    const restored = yield* fs
      .makeDirectory(path.dirname(absolute(move.from)), { recursive: true })
      .pipe(
        Effect.andThen(fs.rename(absolute(move.to), absolute(move.from))),
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
    if (!restored) continue;
    delete docs[move.to];
    held.add(move.from);
    restoredMoves.push({ from: move.to, to: move.from });
    yield* removeEmptyFolders(folder, path.dirname(absolute(move.to)));
  }
  const store: Store = {
    version: 1,
    docs,
    held: [...held],
    log: before.store.log.map((item) => (item.id === logId ? { ...item, undone: true } : item)),
  };
  const json = yield* encodeStore(store).pipe(Effect.mapError(fail("保存整理记录失败")));
  yield* writeText(path.join(folder, STORE_DIR, STORE_FILE), `${json}\n`);
  yield* carryFeishuRecords(folder, restoredMoves);
  const after = yield* buildState(config, paths.defaultFolder);
  if (after.state.scanStatus === "complete") yield* persist(folder, after.store, after.state.docs);
  return yield* responseState(after.state, paged);
});

/** What the conversation that uploads to Feishu is told, with the files it has to handle. */
function feishuSyncTask(
  folder: string,
  logPath: string,
  rootPath: string,
  pending: ReadonlyArray<VibeBossKnowledgeDoc>,
  tokens: ReadonlyMap<string, string>,
  uploads: ReadonlyMap<string, { path: string; token?: string | undefined }>,
): string {
  return [
    "# 把知识库同步到飞书",
    "",
    `知识库文件夹：${folder}`,
    "",
    "用你手上的飞书工具，逐个处理下面“待同步”清单里的文件：",
    "",
    "- Markdown（.md）：建成飞书文档，标题用文件名（不带扩展名）。",
    "- HTML（.html）：建一篇同名飞书文档，把这个 HTML 文件插入文档；工具做不到插入时，把它作为文件上传。",
    "- 其他格式（PPT、Word、Excel、PDF 等）：作为文件上传到飞书云空间。",
    "- 清单里标了“有更新”的文件上次传过：按它的 token 更新原来那一份，不另建；找不到原件才新建。",
    "- 新文件上传前，先看目标子文件夹里有没有同名文件：有就更新它，不要传出第二份。",
    "- 这是单向同步：本地是唯一的原件，只把本地传到飞书，不改、不删本地文件，也不把飞书上的改动拿回来。",
    "",
    "## 放在哪",
    "",
    `只在一个飞书文件夹里操作，它的链接记在 ${rootPath}：`,
    "",
    "- 这个文件存在：就用里面记的文件夹，不另找、不另建。",
    '- 这个文件不存在：在用户“我的空间”根目录下新建文件夹“KevinHarness 知识库”（已有同名的就用它），权限保持默认的仅自己可见，不要分享给别人；然后把它写进这个文件，内容是一行 JSON：`{"url":"文件夹链接","token":"文件夹 token"}`。',
    "- 在这个文件夹里按文件的“分类/分组”建子文件夹，没有就新建。不要动这个文件夹以外的任何飞书内容。",
    "",
    "## 记录",
    "",
    `每传完一个，立刻往 ${logPath} 追加一行 JSON（不要改已有的行）：`,
    "",
    '`{"path":"清单里的相对路径，一字不差","url":"飞书链接","token":"飞书里这份文件或文档的 token","at":"当前时间，ISO 8601 格式"}`',
    "",
    "某个文件传不上去就跳过，接着传下一个，最后把没传成的列出来并说明原因。中途被打断也没关系，下次只会列出还没同步的。",
    "没有可用的飞书工具时，直接告诉用户需要先装好飞书 MCP，不要用别的办法代替。",
    "",
    `## 待同步（${pending.length} 个）`,
    "",
    ...(pending.some((doc) => doc.generated)
      ? [
          "主题文档只上传清单中的副本正文。标题和目录按清单标注，记录 path 用副本相对路径。有 token 时更新对应文档，首次上传即使同名也新建。不要读取或上传本地生成目录。",
          "",
        ]
      : []),
    ...pending.map((doc) => {
      const upload = uploads.get(doc.path);
      const note = upload
        ? `（主题文档，标题 ${JSON.stringify(doc.topic)}，目录 ${JSON.stringify(doc.category + "/主题")}）`
        : "";
      const changed =
        doc.feishu === "changed"
          ? `（有更新，原链接：${doc.feishuUrl ?? "未知"}，token：${upload?.token ?? tokens.get(doc.path) ?? "未知"}）`
          : "";
      return `- \`${upload?.path ?? doc.path}\`${note}${changed}`;
    }),
    "",
  ].join("\n");
}

/** Writes the task file for the files not yet on Feishu and returns the message that starts the upload. */
export const prepareFeishuSync = Effect.fn("VibeBossKnowledge.prepareFeishuSync")(function* () {
  const path = yield* Path.Path;
  const paths = yield* resolvePaths;
  const config = yield* loadConfig(paths.configPath);
  const folder = config.folder;
  if (folder === null) return yield* new VibeBossError({ detail: "还没有设置知识库位置。" });
  const { state: originals } = yield* buildState(config, paths.defaultFolder);
  const records = (yield* loadFeishuRecords(folder)).data;
  const { state, uploads } = yield* includeTopics(originals, records);
  if (state.scanStatus !== "complete") {
    return yield* new VibeBossError({ detail: "文件清单未能完整读取，刷新后可重新同步。" });
  }
  const pending = state.docs.filter((doc) => doc.organized && doc.feishu !== "synced");
  for (const doc of pending) {
    const upload = uploads.get(doc.path);
    if (upload && !(yield* stageUpload(folder, upload).pipe(Effect.orElseSucceed(() => false))))
      return yield* new VibeBossError({ detail: "无法准备主题文档上传副本，请检查文件后重试。" });
  }
  const taskPath = path.join(folder, STORE_DIR, FEISHU_TASK_FILE);
  yield* writeText(
    taskPath,
    feishuSyncTask(
      folder,
      path.join(folder, STORE_DIR, FEISHU_LOG_FILE),
      path.join(folder, STORE_DIR, FEISHU_ROOT_FILE),
      pending,
      new Map(
        [...records.values()].flatMap((record) =>
          record.token === undefined ? [] : [[record.path, record.token] as const],
        ),
      ),
      uploads,
    ),
  );
  return {
    pending: pending.length,
    prompt: `按 ${taskPath} 里的说明，把知识库里待同步的 ${pending.length} 个文件同步到飞书。`,
  };
});
