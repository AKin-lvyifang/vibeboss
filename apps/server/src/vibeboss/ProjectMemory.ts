// VibeBoss: project memory. Plain Markdown in `<project>/.vibeboss-memory/`, shared by every agent
// on the project. The main agent writes it through a tool and the user through Settings; members
// only read it. Every write is logged with the previous content, so it can be undone for 90 days.
// The log and the backups live in the server's state folder, not in the project.
// oxlint-disable effecttsgo/node-builtin-import -- small synchronous hashes and ids.
import * as NodeCrypto from "node:crypto";

import { VibeBossError } from "@t3tools/contracts/vibeboss";
import type {
  VibeBossMemoryAuthor,
  VibeBossMemoryFile,
  VibeBossMemoryKind,
  VibeBossMemoryLogEntry,
  VibeBossMemoryState,
} from "@t3tools/contracts/vibebossMemory";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { atomic } from "./RulesVersions.ts";

import {
  memoryGaps,
  overview,
  overviewHint,
  specIntro,
  specList,
  taskHint,
} from "./ProjectMemoryText.ts";
import * as ServerConfig from "../config.ts";

export const MEMORY_FOLDER = ".vibeboss-memory";
const LEGACY_FOLDER = ".codex-memory";
export const serialized = Semaphore.makeUnsafe(1).withPermits(1);
const MAX_FILE_BYTES = 64 * 1024;
const KEEP_DAYS = 90;
const RECENT = 5;
/** Prompts a main conversation may send without writing memory before it is reminded. */
const REMIND_AFTER = 8;

const fail = (detail: string, cause?: unknown) =>
  new VibeBossError({ detail, ...(cause === undefined ? {} : { cause }) });
/** Keeps a VibeBossError's own wording; anything else becomes `detail`. */
const isVibeBossError = Schema.is(VibeBossError);
const failsAs =
  (detail: string) =>
  <A, E, R>(self: Effect.Effect<A, E, R>): Effect.Effect<A, VibeBossError, R> =>
    Effect.mapError(self, (cause) => (isVibeBossError(cause) ? cause : fail(detail, cause)));

const KIND_TITLES: Record<VibeBossMemoryKind, string> = {
  current: "现状",
  decisions: "决策",
  spec: "项目规范",
  task: "任务",
  archive: "归档",
};

/**
 * The memory file a relative path names, or an error a user or agent can act on. Only
 * `current.md`, `decisions.md`, `tasks/<name>.md` and Markdown under `spec/` and `archive/` exist.
 */
export function classifyPath(input: string): { path: string; kind: VibeBossMemoryKind } | string {
  const parts = input
    .replaceAll("\\", "/")
    .split("/")
    .map((part) => part.trim())
    .filter((part) => part !== "" && part !== ".");
  if (parts.length === 0) return "缺少文件路径";
  if (parts.some((part) => part === ".." || part.startsWith("."))) {
    return `路径 ${input} 不能含 .. 或以点开头的部分`;
  }
  const path = parts.join("/");
  if (!path.endsWith(".md")) return `只能写 Markdown 文件（.md）：${input}`;
  if (path === "current.md") return { path, kind: "current" };
  if (path === "decisions.md") return { path, kind: "decisions" };
  if (parts[0] === "spec" && parts.length >= 2) return { path, kind: "spec" };
  if (parts[0] === "tasks" && parts.length === 2) return { path, kind: "task" };
  if (parts[0] === "archive" && parts.length >= 2) return { path, kind: "archive" };
  return `${input} 不在项目记忆里：只能是 current.md、decisions.md、tasks/<名称>.md，或 spec/、archive/ 下的 .md`;
}

const titleOf = (path: string) => path.split("/").at(-1)!.replace(/\.md$/, "");

/** How a change reads in the update log: "现状", "项目规范“界面/文案”". */
function describePath(path: string, kind: VibeBossMemoryKind): string {
  if (kind === "current" || kind === "decisions") return KIND_TITLES[kind];
  const name = path.split("/").slice(1).join("/").replace(/\.md$/, "");
  return `${KIND_TITLES[kind]}“${name}”`;
}

/** Decisions are only added to: an agent's new text must keep every earlier line in order. */
export function keepsEarlierText(before: string, after: string): boolean {
  return after.trimEnd().startsWith(before.trimEnd());
}

export interface MemoryWriter {
  readonly author: VibeBossMemoryAuthor;
  readonly source: string;
  /** The conversation that wrote, so its quiet-prompt count starts over. */
  readonly threadId?: string;
}

const SKELETON: ReadonlyArray<readonly [string, string]> = [
  ["current.md", "# 现状\n\n## 正在做\n\n## 下一步\n"],
  ["decisions.md", "# 决策\n\n"],
];

const LogEntry = Schema.Struct({
  id: Schema.String,
  at: Schema.String,
  author: Schema.Literals(["agent", "user", "system"]),
  summary: Schema.String,
  source: Schema.String,
  /** Each changed file with its content before (null: it did not exist) and a hash after. */
  changes: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      before: Schema.NullOr(Schema.String),
      afterHash: Schema.NullOr(Schema.String),
    }),
  ),
  undone: Schema.Boolean,
});
type LogEntry = typeof LogEntry.Type;
const decodeLine = Schema.decodeUnknownOption(Schema.fromJsonString(LogEntry));
const encodeLine = Schema.encodeSync(Schema.fromJsonString(LogEntry));

export const hashOf = (content: string) =>
  NodeCrypto.createHash("sha256").update(content).digest("hex");

const logFile = Effect.fn("VibeBossMemory.logFile")(function* (root: string) {
  const config = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  const key = NodeCrypto.createHash("sha256").update(root).digest("hex").slice(0, 16);
  return path.join(config.stateDir, "vibeboss", "memory", `${key}.jsonl`);
});

export const readLog = Effect.fn("VibeBossMemory.readLog")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const raw = yield* fs.readFileString(yield* logFile(root)).pipe(
    Effect.catchIf(
      (e) => e.reason._tag === "NotFound",
      () => Effect.succeed(""),
    ),
  );
  const entries: Array<LogEntry> = [];
  for (const line of raw.split("\n")) {
    const entry = decodeLine(line);
    if (Option.isSome(entry)) entries.push(entry.value);
  }
  return entries;
});

export const writeLog = Effect.fn("VibeBossMemory.writeLog")(function* (
  root: string,
  entries: ReadonlyArray<LogEntry>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = yield* logFile(root);
  const cutoff = (yield* Clock.currentTimeMillis) - KEEP_DAYS * 24 * 60 * 60 * 1000;
  const kept = entries.filter((entry) => Date.parse(entry.at) >= cutoff);
  yield* fs.makeDirectory(path.dirname(file), { recursive: true });
  yield* atomic(file, kept.map((entry) => `${encodeLine(entry)}\n`).join(""));
});

const publicEntry = (entry: LogEntry): VibeBossMemoryLogEntry => ({
  id: entry.id,
  at: entry.at,
  author: entry.author,
  summary: entry.summary,
  source: entry.source,
  paths: entry.changes.map((change) => change.path),
  undone: entry.undone,
});

/**
 * Bookkeeping beside the log: when the memory was last tidied, how many main conversations have
 * started since, and how many prompts each conversation has sent since it last wrote memory.
 */
const Receipt = Schema.Struct({
  providerThreadId: Schema.String,
  nativeThreadId: Schema.NullOr(Schema.String),
  compactionId: Schema.NullOr(Schema.String),
  resetRunId: Schema.NullOr(Schema.String),
  scannedAt: Schema.Number,
  attemptId: Schema.String,
  runId: Schema.String,
  previousCount: Schema.optional(Schema.Number),
});
type Receipt = typeof Receipt.Type;
const Meta = Schema.Struct({
  overviewTurns: Schema.optional(Schema.Record(Schema.String, Schema.Number)),
  delivered: Schema.optional(Schema.Record(Schema.String, Receipt)),
  members: Schema.optional(Schema.Record(Schema.String, Receipt)),
  root: Schema.String,
  lastTidyAt: Schema.String,
  sessions: Schema.Number,
  quiet: Schema.Record(Schema.String, Schema.Number),
});
export type MemoryMeta = typeof Meta.Type;
const decodeMeta = Schema.decodeUnknownOption(Schema.fromJsonString(Meta));
const encodeMeta = Schema.encodeSync(Schema.fromJsonString(Meta));
const KEEP_QUIET_THREADS = 200;

const metaFile = Effect.fn("VibeBossMemory.metaFile")(function* (root: string) {
  return (yield* logFile(root)).replace(/\.jsonl$/, ".meta.json");
});

export const readMeta = Effect.fn("VibeBossMemory.readMeta")(function* (
  root: string,
): Effect.fn.Return<
  MemoryMeta,
  never,
  FileSystem.FileSystem | Path.Path | ServerConfig.ServerConfig
> {
  const fs = yield* FileSystem.FileSystem;
  const raw = yield* fs.readFileString(yield* metaFile(root)).pipe(Effect.option);
  const meta = Option.isNone(raw) ? Option.none() : decodeMeta(raw.value);
  if (Option.isSome(meta)) return meta.value;
  return {
    root,
    lastTidyAt: DateTime.formatIso(yield* DateTime.now),
    sessions: 0,
    quiet: {},
  } satisfies MemoryMeta;
});

// Proposals can already hold the file lock when they update bookkeeping.
const metaLock = Semaphore.makeUnsafe(1).withPermits(1);
function recent<T>(
  record: Readonly<Record<string, T>> | undefined,
  id: string,
  value: T | undefined,
) {
  const next = { ...record };
  delete next[id];
  if (value !== undefined) next[id] = value;
  return Object.fromEntries(Object.entries(next).slice(-KEEP_QUIET_THREADS));
}

export const updateMeta = Effect.fn("VibeBossMemory.updateMeta")(function* (
  root: string,
  change: (meta: MemoryMeta) => MemoryMeta,
) {
  const original = yield* readMeta(root);
  const next = change(original);
  if (next !== original) yield* atomic(yield* metaFile(root), encodeMeta(next));
  return next;
}, metaLock);

/** Every project whose memory has bookkeeping, for the tidy worker to check. */
export const listMetas = Effect.fn("VibeBossMemory.listMetas")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = path.dirname(yield* logFile(""));
  const metas: Array<MemoryMeta> = [];
  for (const name of yield* fs.readDirectory(dir).pipe(Effect.orElseSucceed(() => []))) {
    if (!name.endsWith(".meta.json")) continue;
    const raw = yield* fs.readFileString(path.join(dir, name)).pipe(Effect.option);
    const meta = Option.isNone(raw) ? Option.none() : decodeMeta(raw.value);
    if (Option.isSome(meta)) metas.push(meta.value);
  }
  return metas;
});

export const markWritten = Effect.fn("VibeBossMemory.markWritten")(function* (
  root: string,
  threadId: string | undefined,
  kind?: VibeBossMemoryKind,
) {
  if (threadId === undefined) return;
  yield* updateMeta(root, (meta) => {
    const count = meta.overviewTurns?.[threadId];
    return {
      ...meta,
      quiet: recent(meta.quiet, threadId, 0),
      overviewTurns: recent(
        meta.overviewTurns,
        threadId,
        kind === "current" ? undefined : kind === "task" ? (count ?? 0) : count,
      ),
    };
  });
});

export const folderOf = Effect.fn("VibeBossMemory.folderOf")(function* (root: string) {
  return (yield* Path.Path).join(root, MEMORY_FOLDER);
});

export const readOptional = Effect.fn("VibeBossMemory.readOptional")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  return Option.getOrNull(yield* fs.readFileString(file).pipe(Effect.option));
});

const listMarkdown = Effect.fn("VibeBossMemory.listMarkdown")(function* (base: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const found: Array<{ path: string; size: number; modifiedAt: string }> = [];
  const pending = [""];
  while (pending.length > 0) {
    const dir = pending.shift()!;
    const names = yield* fs
      .readDirectory(path.join(base, dir))
      .pipe(Effect.orElseSucceed(() => []));
    for (const name of names.toSorted((a, b) => a.localeCompare(b))) {
      if (name.startsWith(".")) continue;
      const rel = dir === "" ? name : `${dir}/${name}`;
      const info = yield* fs.stat(path.join(base, rel)).pipe(Effect.option);
      if (Option.isNone(info)) continue;
      if (info.value.type === "Directory") pending.push(rel);
      else if (name.endsWith(".md")) {
        found.push({
          path: rel,
          size: Number(info.value.size),
          modifiedAt: Option.match(info.value.mtime, {
            onNone: () => "1970-01-01T00:00:00.000Z",
            onSome: (time) => time.toISOString(),
          }),
        });
      }
    }
  }
  return found.toSorted((a, b) => a.path.localeCompare(b.path));
});

export const listFiles = Effect.fn("VibeBossMemory.listFiles")(function* (folder: string) {
  const files: Array<VibeBossMemoryFile> = [];
  for (const entry of yield* listMarkdown(folder)) {
    const known = classifyPath(entry.path);
    if (typeof known === "string") continue;
    files.push({ ...entry, kind: known.kind, title: titleOf(entry.path) });
  }
  return files;
});

/** Caller holds serialized across validation and these logged file changes. */
export const applyChangeLocked = Effect.fn("VibeBossMemory.applyChange")(function* (
  root: string,
  change: {
    readonly author: VibeBossMemoryAuthor;
    readonly summary: string;
    readonly source: string;
    readonly files: ReadonlyArray<{ readonly path: string; readonly content: string | null }>;
  },
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const folder = yield* folderOf(root);
  const changes: Array<LogEntry["changes"][number]> = [];
  for (const file of change.files) {
    const absolute = path.join(folder, file.path);
    const before = yield* readOptional(absolute);
    if (before === file.content) continue;
    if (file.content === null) {
      yield* fs.remove(absolute).pipe(Effect.ignore);
    } else {
      yield* fs.makeDirectory(path.dirname(absolute), { recursive: true });
      yield* fs.writeFileString(absolute, file.content);
    }
    changes.push({
      path: file.path,
      before,
      afterHash: file.content === null ? null : hashOf(file.content),
    });
  }
  if (changes.length === 0) return null;
  const entry: LogEntry = {
    id: NodeCrypto.randomUUID(),
    at: DateTime.formatIso(yield* DateTime.now),
    author: change.author,
    summary: change.summary,
    source: change.source,
    changes,
    undone: false,
  };
  yield* writeLog(root, [...(yield* readLog(root)), entry]);
  return entry;
});
const applyChange = (...args: Parameters<typeof applyChangeLocked>) =>
  serialized(applyChangeLocked(...args));

/**
 * Copies a `.codex-memory/` folder's Markdown into the new layout and leaves the old folder as it
 * is: current.md stays current.md, spec/ stays spec/, each task folder becomes one task file.
 */
export function planLegacyImport(
  files: ReadonlyArray<{ readonly path: string; readonly content: string }>,
): Array<{ path: string; content: string }> {
  const out = new Map<string, string>();
  const tasks = new Map<string, Array<string>>();
  for (const file of files) {
    const parts = file.path.split("/");
    if (file.path === "current.md") out.set("current.md", file.content);
    else if (parts[0] === "spec" && parts.length >= 2) out.set(file.path, file.content);
    else if (parts[0] === "archive" && parts.length >= 2) out.set(file.path, file.content);
    else if (parts[0] === "tasks" && parts[1] === "active" && parts.length >= 4) {
      const section = `## ${titleOf(parts.slice(3).join("/"))}\n\n${file.content.trim()}\n`;
      tasks.set(parts[2]!, [...(tasks.get(parts[2]!) ?? []), section]);
    } else if (parts[0] === "tasks" && parts[1] === "archive" && parts.length >= 4) {
      out.set(`archive/${parts.slice(2).join("/")}`, file.content);
    }
  }
  for (const [name, sections] of tasks) out.set(`tasks/${name}.md`, sections.join("\n"));
  return [...out].map(([path, content]) => ({ path, content }));
}

const readLegacy = Effect.fn("VibeBossMemory.readLegacy")(function* (root: string) {
  const path = yield* Path.Path;
  const base = path.join(root, LEGACY_FOLDER);
  const files: Array<{ path: string; content: string }> = [];
  for (const entry of yield* listMarkdown(base)) {
    const content = yield* readOptional(path.join(base, entry.path));
    if (content !== null) files.push({ path: entry.path, content });
  }
  return files;
});

const isDirectory = Effect.fn("VibeBossMemory.isDirectory")(function* (dir: string) {
  const fs = yield* FileSystem.FileSystem;
  const info = yield* fs.stat(dir).pipe(Effect.option);
  return Option.isSome(info) && info.value.type === "Directory";
});

export const getState = Effect.fn("VibeBossMemory.getState")(function* (root: string | undefined) {
  const path = yield* Path.Path;
  const empty: VibeBossMemoryState = {
    available: false,
    exists: false,
    folder: "",
    legacy: false,
    files: [],
    recent: [],
    logCount: 0,
  };
  if (root === undefined || !(yield* isDirectory(root))) return empty;
  const folder = yield* folderOf(root);
  const exists = yield* isDirectory(folder);
  const log = (yield* readLog(root)).toReversed();
  return {
    available: true,
    exists,
    folder,
    legacy: yield* isDirectory(path.join(root, LEGACY_FOLDER)),
    files: exists ? yield* listFiles(folder) : [],
    recent: log.slice(0, RECENT).map(publicEntry),
    logCount: log.length,
  } satisfies VibeBossMemoryState;
}, failsAs("读取项目记忆失败"));

/**
 * Creates the folder with an empty current.md and decisions.md, copying in a `.codex-memory/`
 * folder when the project has one. Does nothing when the folder is already there.
 */
export const ensure = Effect.fn("VibeBossMemory.ensure")(function* (
  root: string,
  source: string,
  author: VibeBossMemoryAuthor,
) {
  const folder = yield* folderOf(root);
  if (yield* isDirectory(folder)) return false;
  const legacy = planLegacyImport(yield* readLegacy(root));
  const files = new Map<string, string>(SKELETON);
  for (const file of legacy) files.set(file.path, file.content);
  yield* (yield* FileSystem.FileSystem).makeDirectory(folder, { recursive: true });
  yield* updateMeta(root, (meta) => ({ ...meta }));
  yield* applyChange(root, {
    author,
    summary: legacy.length > 0 ? "建立项目记忆，照搬 Codex 旧记忆" : "建立项目记忆",
    source,
    files: [...files].map(([path, content]) => ({ path, content })),
  });
  return true;
}, failsAs("建立项目记忆失败"));

export const readFile = Effect.fn("VibeBossMemory.readFile")(function* (
  root: string,
  input: string,
) {
  const known = classifyPath(input);
  if (typeof known === "string") return yield* fail(known);
  const content = yield* readOptional((yield* Path.Path).join(yield* folderOf(root), known.path));
  if (content === null) return yield* fail(`没有这份文件：${known.path}`);
  return { path: known.path, content };
}, failsAs("读取项目记忆失败"));

export const writeFile = Effect.fn("VibeBossMemory.writeFile")(function* (
  root: string,
  input: { readonly path: string; readonly content: string },
  by: MemoryWriter,
) {
  const known = classifyPath(input.path);
  if (typeof known === "string") return yield* fail(known);
  if (Buffer.byteLength(input.content) > MAX_FILE_BYTES) {
    return yield* fail(`${known.path} 超过 64KB，请拆成几份或把过期内容移到归档`);
  }
  if (!(yield* isDirectory(yield* folderOf(root)))) yield* ensure(root, by.source, "system");
  const absolute = (yield* Path.Path).join(yield* folderOf(root), known.path);
  const before = yield* readOptional(absolute);
  if (
    by.author === "agent" &&
    known.kind === "decisions" &&
    before !== null &&
    !keepsEarlierText(before, input.content)
  ) {
    return yield* fail("决策只能往后追加：保留原有全文，把新决策加在末尾");
  }
  const created = before === null && known.kind !== "current" && known.kind !== "decisions";
  const entry = yield* applyChange(root, {
    author: by.author,
    source: by.source,
    summary: `${created ? "新建" : ""}${describePath(known.path, known.kind)}`,
    files: [{ path: known.path, content: input.content }],
  });
  yield* markWritten(root, by.threadId, known.kind);
  return { path: known.path, logId: entry?.id ?? null };
}, failsAs("保存项目记忆失败"));

/** Moves a finished task to the archive, numbering the name when it is taken. */
export const archiveTask = Effect.fn("VibeBossMemory.archiveTask")(function* (
  root: string,
  input: string,
  by: MemoryWriter,
  stillListed = false,
) {
  const known = classifyPath(input);
  if (typeof known === "string") return yield* fail(known);
  if (known.kind !== "task") return yield* fail("只有任务能归档");
  const path = yield* Path.Path;
  const folder = yield* folderOf(root);
  const content = yield* readOptional(path.join(folder, known.path));
  if (content === null) return yield* fail(`没有这份文件：${known.path}`);
  const name = titleOf(known.path);
  let target = `archive/${name}.md`;
  for (let n = 2; (yield* readOptional(path.join(folder, target))) !== null; n += 1) {
    target = `archive/${name}-${n}.md`;
  }
  yield* applyChange(root, {
    author: by.author,
    source: by.source,
    summary: `归档任务“${name}”`,
    files: [
      { path: target, content },
      { path: known.path, content: null },
    ],
  });
  yield* markWritten(root, by.threadId, stillListed ? "task" : undefined);
  return { path: target };
}, failsAs("归档任务失败"));

/**
 * Puts back what one change replaced. Refused when a file changed again afterwards, so an undo
 * never throws away a later edit.
 */
export const undo = Effect.fn("VibeBossMemory.undo")(
  function* (root: string, logId: string) {
    const path = yield* Path.Path;
    const folder = yield* folderOf(root);
    const log = yield* readLog(root);
    const entry = log.find((candidate) => candidate.id === logId);
    if (entry === undefined) return yield* fail("找不到这条更新记录");
    if (entry.undone) return yield* fail("这条更新已经撤销过了");
    for (const change of entry.changes) {
      const now = yield* readOptional(path.join(folder, change.path));
      if ((now === null ? null : hashOf(now)) !== change.afterHash) {
        return yield* fail(`${change.path} 之后又改过，不能单独撤销这一条`);
      }
    }
    const fs = yield* FileSystem.FileSystem;
    for (const change of entry.changes) {
      const absolute = path.join(folder, change.path);
      if (change.before === null) yield* fs.remove(absolute).pipe(Effect.ignore);
      else {
        yield* fs.makeDirectory(path.dirname(absolute), { recursive: true });
        yield* fs.writeFileString(absolute, change.before);
      }
    }
    yield* writeLog(
      root,
      log.map((candidate) => (candidate.id === logId ? { ...candidate, undone: true } : candidate)),
    );
  },
  serialized,
  failsAs("撤销失败"),
);

export const getLog = Effect.fn("VibeBossMemory.getLog")(function* (root: string | undefined) {
  if (root === undefined) return { entries: [] };
  return { entries: (yield* readLog(root)).toReversed().map(publicEntry) };
}, failsAs("读取更新记录失败"));

export type MemoryRole = "main" | "member";

export const taskNames = Effect.fn("ProjectMemory.taskNames")(function* (root: string) {
  const path = yield* Path.Path;
  return (yield* listMarkdown(path.join(yield* folderOf(root), "tasks"))).map((file) =>
    titleOf(file.path),
  );
});

export function memoryNote(input: {
  readonly folder: string;
  readonly role: MemoryRole;
  readonly full: boolean;
  readonly files: ReadonlyArray<string>;
  readonly specs?: ReadonlyArray<string>;
  readonly gaps?: ReadonlyArray<string>;
  readonly current: string | null;
  readonly justCreated: boolean;
  readonly remind?: boolean;
  readonly remindOverview?: boolean;
}): string {
  const lines = ["<project_memory>", `项目记忆在 ${input.folder}，所有智能体共用。`];
  if (input.full) {
    if (input.files.length) lines.push(`现有文件：${input.files.join("、")}`);
    const current = overview(input.current);
    if (current.text)
      lines.push(
        "总览（current.md）：",
        current.visible + (current.truncated ? "\n……（太长，余下的直接读文件）" : ""),
      );
    lines.push(
      "先看 current.md，再读相关任务 tasks/<名称>.md，接着对照规范清单。动手前必须读完相关规范全文，不相关的不用读。需要时再查 decisions.md 和 archive/。",
    );
  }
  if (input.specs?.length)
    lines.push(input.full ? "规范清单：" : "规范有新增或改动，相关的重新读。", ...input.specs);
  if (input.role === "member") {
    lines.push(
      input.full
        ? "成员只读，不修改项目记忆，值得记的结论交回主控。"
        : "成员只读，先看 current.md，没读过的相关规范先读全文再动手。",
    );
  } else {
    if (input.justCreated) lines.push("项目记忆刚建好，先写 current.md。");
    if (input.full)
      lines.push(
        "主控只用 project_memory_write 写记忆，便于查看和撤销。成员交回的结论由你判断后并入。",
        "- 跨会话任务的进度和范围写进任务文件。current.md 只记当下，每项简写目标、进度、下一步，指向任务文件和相关规范。结束就移除并用 project_memory_archive 归档。",
        "- 用户确认的决定带日期追加到 decisions.md，保留旧文。",
        "- 长期规则和值得记的坑写到 spec/，可分目录。任务结束不删规范，失效或被取代时改原文件。",
        "不记闲聊、未确认的想法、密钥或代码和 git 已说明的内容。",
        ...(input.gaps ?? []),
      );
    else
      lines.push(
        "先看 current.md，没读过的相关规范先读全文再动手。主控用 project_memory_write 更新进度、任务、决定和规则，任务结束就从总览移除。",
      );
    if (input.remindOverview)
      lines.push(
        `任务更新后已 ${REMIND_AFTER} 轮没动 current.md，请补上在做但未列出的任务，移除已结束的任务，无变化就不写。`,
      );
    else if (input.remind)
      lines.push(
        `这个会话已经 ${REMIND_AFTER} 轮没更新项目记忆了，有新决定、进度或教训就补记，没有就不用写。`,
      );
  }
  return [...lines, "</project_memory>"].join("\n");
}

export type NoteTarget = Omit<Receipt, "scannedAt" | "previousCount">;

export const dropNote = Effect.fn("ProjectMemory.dropNote")(
  function* (root: string, threadId: string, role: MemoryRole, attempts: readonly string[]) {
    const key = role === "member" ? "members" : "delivered";
    yield* updateMeta(root, (meta) => {
      const last = meta[key]?.[threadId];
      if (!last || !attempts.includes(last.attemptId)) return meta;
      const before = last.previousCount;
      const restore =
        before !== undefined &&
        meta.overviewTurns?.[threadId] === (before + 1 >= REMIND_AFTER ? undefined : before + 1);
      return {
        ...meta,
        [key]: recent<Receipt>(meta[key], threadId, undefined),
        ...(restore ? { overviewTurns: recent(meta.overviewTurns, threadId, before) } : {}),
      };
    });
  },
  (effect) => Effect.ignore(effect),
);

const emptyNote = { note: "", accepted: Effect.void, dropped: Effect.void };
export const promptNote = Effect.fn("VibeBossMemory.promptNote")(
  function* (input: {
    readonly root: string | undefined;
    readonly role: MemoryRole;
    readonly first: boolean;
    readonly source: string;
    readonly threadId: string;
    readonly target: NoteTarget;
    readonly recovered?: boolean;
  }) {
    const { root, threadId, role, target } = input;
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    if (!path.isAbsolute(stateDir) || root === undefined || !(yield* isDirectory(root)))
      return emptyNote;
    const folder = yield* folderOf(root);
    let justCreated = false;
    if (!(yield* isDirectory(folder))) {
      if (role === "member") return emptyNote;
      justCreated = yield* ensure(root, input.source, "system");
    }
    const key = role === "member" ? "members" : "delivered";
    let remind = false;
    const meta =
      role === "member"
        ? yield* readMeta(root)
        : yield* updateMeta(root, (meta) => {
            const quiet = (meta.quiet[threadId] ?? 0) + 1;
            remind = quiet >= REMIND_AFTER;
            return { ...meta, quiet: recent(meta.quiet, threadId, remind ? 0 : quiet) };
          });
    const previous = meta[key]?.[threadId];
    // Some adapters assign the native id only after the first prompt. Bind it
    // on the next delivery, without treating that first assignment as a switch.
    const full =
      justCreated ||
      input.recovered ||
      !previous ||
      previous.providerThreadId !== target.providerThreadId ||
      (previous.nativeThreadId !== null && previous.nativeThreadId !== target.nativeThreadId) ||
      previous.compactionId !== target.compactionId ||
      previous.resetRunId !== target.resetRunId;
    const count =
      role === "main" && previous?.runId !== target.runId
        ? meta.overviewTurns?.[threadId]
        : undefined;
    const remindOverview = count !== undefined && count + 1 >= REMIND_AFTER;
    const scannedAt = yield* Clock.currentTimeMillis;
    const files = full ? yield* listFiles(folder) : [];
    const specs = full
      ? files.filter((f) => f.kind === "spec")
      : (yield* listMarkdown(path.join(folder, "spec")))
          .filter((f) => Date.parse(f.modifiedAt) >= previous.scannedAt)
          .map((f) => ({ path: "spec/" + f.path }));
    const descriptions = yield* Effect.forEach(specs, (f) =>
      Effect.gen(function* () {
        const content = yield* readOptional(path.join(folder, f.path));
        return { path: f.path, ...specIntro(content ?? "") };
      }),
    );
    const current = full ? yield* readOptional(path.join(folder, "current.md")) : null;
    const emptyCurrent = !current?.trim() || current.trim() === SKELETON[0]![1].trim();
    const note = memoryNote({
      folder,
      role,
      full,
      files: files.filter((f) => f.kind !== "spec").map((f) => f.path),
      specs: specList(descriptions),
      gaps:
        full && role === "main"
          ? memoryGaps(
              current ?? "",
              files.filter((f) => f.kind === "task").map((f) => titleOf(f.path)),
              descriptions.filter((d) => !d.hasIntro).map((d) => d.path),
            )
          : [],
      current: emptyCurrent ? null : current,
      justCreated: justCreated && emptyCurrent,
      remind,
      remindOverview,
    });
    const env = yield* Effect.context<
      FileSystem.FileSystem | Path.Path | ServerConfig.ServerConfig
    >();
    const accepted = updateMeta(root, (latest) => {
      const last = latest[key]?.[threadId];
      const advance =
        count !== undefined &&
        last?.runId !== target.runId &&
        latest.overviewTurns?.[threadId] === count;
      const receipt: Receipt = {
        ...target,
        scannedAt,
        ...(advance ? { previousCount: count } : {}),
      };
      return {
        ...latest,
        [key]: recent(latest[key], threadId, receipt),
        sessions:
          latest.sessions +
          (role === "main" && input.first && last?.runId !== target.runId ? 1 : 0),
        ...(advance
          ? {
              overviewTurns: recent(
                latest.overviewTurns,
                threadId,
                remindOverview ? undefined : count + 1,
              ),
            }
          : {}),
      };
    }).pipe(Effect.provide(env), Effect.ignore);
    const dropped = dropNote(root, threadId, role, [target.attemptId]).pipe(Effect.provide(env));
    return { note, accepted, dropped };
  },
  Effect.orElseSucceed(() => emptyNote),
);

const hintFor = Effect.fn("VibeBossMemory.hint")(
  function* (root: string, input: string, content?: string) {
    const known = classifyPath(input);
    if (typeof known === "string") return;
    if (content !== undefined) {
      if (known.kind === "current") return overviewHint(content);
      if (known.kind === "spec" && !specIntro(content).hasIntro)
        return "请在一级标题下补一行「介绍：管什么，什么时候要读」。";
    }
    if (known.kind !== "task") return;
    const current = yield* readFile(root, "current.md");
    const names = yield* taskNames(root);
    return taskHint(
      current.content,
      names,
      known.path.slice("tasks/".length, -3),
      content === undefined,
    );
  },
  Effect.orElseSucceed(() => undefined),
);

/** An agent's write, or archive when `content` is absent, with what the overview still needs. */
export const changeByAgent = Effect.fn("VibeBossMemory.changeByAgent")(function* (
  caller: { readonly root: string; readonly source: string; readonly threadId: string },
  path: string,
  content?: string,
) {
  const by = { author: "agent" as const, source: caller.source, threadId: caller.threadId };
  if (content === undefined) {
    const hint = yield* hintFor(caller.root, path);
    const result = yield* archiveTask(caller.root, path, by, !!hint);
    return { path: result.path, ...(hint ? { hint } : {}) };
  }
  const result = yield* writeFile(caller.root, { path, content }, by);
  const hint = yield* hintFor(caller.root, result.path, content);
  return { path: result.path, ...(hint ? { hint } : {}) };
});
