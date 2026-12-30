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
import { atomic, type BeforeRename } from "./RulesVersions.ts";

import {
  memoryGaps,
  overview,
  specIntro,
  specList,
  taskProgress,
  taskList,
} from "./ProjectMemoryText.ts";
import { agentContent, type AgentWrite } from "./ProjectMemoryWrite.ts";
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
export const failsAs =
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
  if (/^[/\\]|[:\0\r\n]/u.test(input)) return "请使用项目记忆文件夹内的相对路径。";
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
  if (!path.endsWith(".md")) return `只支持 Markdown 文件（.md）：${input}`;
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

export interface MemoryWriter {
  readonly author: VibeBossMemoryAuthor;
  readonly source: string;
  /** The conversation that wrote, so its quiet-prompt count starts over. */
  readonly threadId?: string;
}

const OLD_CURRENT = "# 现状\n\n## 正在做\n\n## 下一步\n";
const DEVELOPMENT_SPEC = "spec/研发记录.md";
const SKELETON: ReadonlyArray<readonly [string, string]> = [
  ["current.md", "# 现状\n"],
  ["decisions.md", "# 决策\n\n"],
  [
    DEVELOPMENT_SPEC,
    `# 研发记录

介绍：规定功能的方案和落地记录写在哪、写什么。写功能代码前要读，不写代码的项目用不上。

- 方案：动手前写到 \`docs/建议/<日期>-<主题>.md\`。
- 落地记录：边做边写到 \`docs/更新/<日期>-<功能名>.md\`，写清为什么改、要解决什么、方案、怎么设计、怎么实施、和建议的偏差、怎么验收、留到后续。
- 项目里已有同类文件夹时沿用原来的，不另建。
- 两份都写在仓库的主工作目录，即 \`git worktree list\` 的第一行。
- 改字、样式微调、修小 bug 不用写。
- 要不要提交到 Git，按项目说明执行，没有写明就先询问用户。
`,
  ],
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
});
type Receipt = typeof Receipt.Type;
const Meta = Schema.Struct({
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
) {
  if (threadId === undefined) return;
  yield* updateMeta(root, (meta) => ({ ...meta, quiet: recent(meta.quiet, threadId, 0) }));
});

export const folderOf = Effect.fn("VibeBossMemory.folderOf")(function* (root: string) {
  return (yield* Path.Path).join(root, MEMORY_FOLDER);
});

// Check every component, including the memory folder and a missing file's parents.
export const readOptional = Effect.fn("VibeBossMemory.readOptional")(function* (
  folder: string,
  relative: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let file = folder;
  for (const part of ["", ...relative.split("/")]) {
    if (part) file = path.join(file, part);
    const info = yield* fs.lstat(file).pipe(
      Effect.catchIf(
        (e) => e.reason._tag === "NotFound",
        () => Effect.succeed(null),
      ),
    );
    if (!info) return null;
    if (info.type !== "Directory" && info.type !== "File")
      return yield* fail("项目记忆只支持普通文件，请移除路径中的链接。");
  }
  return yield* fs.readFileString(file);
});

const listMarkdown = Effect.fn("VibeBossMemory.listMarkdown")(function* (
  base: string,
  strict = false,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const found: Array<{ path: string; size: number; modifiedAt: string }> = [];
  const pending = [""];
  if (!strict && !(yield* isDirectory(base))) return found;
  while (pending.length > 0) {
    const dir = pending.shift()!;
    const listing = fs.readDirectory(path.join(base, dir));
    const names = yield* strict ? listing : listing.pipe(Effect.orElseSucceed(() => []));
    for (const name of names.toSorted((a, b) => a.localeCompare(b))) {
      if (name.startsWith(".")) continue;
      const rel = dir === "" ? name : `${dir}/${name}`;
      const stat = fs.lstat(path.join(base, rel));
      const info = yield* strict ? stat : stat.pipe(Effect.orElseSucceed(() => null));
      if (!info) continue;
      if (strict && info.type !== "Directory" && info.type !== "File")
        return yield* fail("项目记忆只支持普通文件，请移除路径中的链接。");
      if (info.type === "Directory") pending.push(rel);
      else if (info.type === "File" && name.endsWith(".md")) {
        found.push({
          path: rel,
          size: Number(info.size),
          modifiedAt: Option.match(info.mtime, {
            onNone: () => "1970-01-01T00:00:00.000Z",
            onSome: (time) => time.toISOString(),
          }),
        });
      }
    }
  }
  return found.toSorted((a, b) => a.path.localeCompare(b.path));
});

export const listFiles = Effect.fn("VibeBossMemory.listFiles")(function* (
  folder: string,
  strict = false,
) {
  const files: Array<VibeBossMemoryFile> = [];
  for (const entry of yield* listMarkdown(folder, strict)) {
    const known = classifyPath(entry.path);
    if (typeof known === "string" || known.path !== entry.path) continue;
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
    readonly files: ReadonlyArray<{
      readonly path: string;
      readonly content: string | null;
      readonly expected?: string | null;
      readonly beforeRename?: BeforeRename;
    }>;
  },
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const folder = yield* folderOf(root);
  const pending: Array<(typeof change.files)[number] & { before: string | null }> = [];
  for (const file of change.files) {
    const before = yield* readOptional(folder, file.path);
    if (file.expected !== undefined && before !== file.expected)
      return yield* fail("项目记忆已更新，请重试。");
    if (before !== file.content) pending.push({ ...file, before });
  }
  if (pending.length === 0) return null;
  const entry: LogEntry = {
    id: NodeCrypto.randomUUID(),
    at: DateTime.formatIso(yield* DateTime.now),
    author: change.author,
    summary: change.summary,
    source: change.source,
    changes: pending.map((file) => ({
      path: file.path,
      before: file.before,
      afterHash: file.content === null ? null : hashOf(file.content),
    })),
    undone: false,
  };
  const put = Effect.fnUntraced(function* (
    file: string,
    content: string | null,
    beforeRename?: BeforeRename,
  ) {
    const absolute = path.join(folder, file);
    if (content === null) yield* fs.remove(absolute);
    else yield* atomic(absolute, content, beforeRename);
  });
  // The log holds the only copy of what a change replaces, so it is written first, and a failed
  // change drops its entry only once every file is back.
  const log = yield* readLog(root);
  yield* writeLog(root, [...log, entry]);
  const written: typeof pending = [];
  yield* Effect.forEach(
    pending,
    (file) =>
      Effect.gen(function* () {
        if ((yield* readOptional(folder, file.path)) !== file.before)
          return yield* fail("项目记忆已更新，请重试。");
        yield* put(file.path, file.content, file.beforeRename);
        written.push(file);
      }),
    { discard: true },
  ).pipe(
    Effect.onError(() =>
      Effect.forEach(
        written,
        ({ path: file, before, content }) =>
          readOptional(folder, file).pipe(
            Effect.flatMap((now) => (now !== content ? Effect.void : put(file, before))),
          ),
        { discard: true },
      ).pipe(Effect.andThen(writeLog(root, log)), Effect.ignore),
    ),
  );
  return entry;
});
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
    const content = yield* readOptional(base, entry.path);
    if (content !== null) files.push({ path: entry.path, content });
  }
  return files;
});

const isDirectory = Effect.fn("VibeBossMemory.isDirectory")(function* (dir: string) {
  const fs = yield* FileSystem.FileSystem;
  const info = yield* fs.lstat(dir).pipe(Effect.option);
  return Option.isSome(info) && info.value.type === "Directory";
});

const filesWithProgress = Effect.fn("ProjectMemory.filesWithProgress")(function* (
  folder: string,
  strict = false,
) {
  const files = yield* listFiles(folder, strict);
  return yield* Effect.forEach(files, (file) =>
    Effect.gen(function* () {
      if (file.kind !== "task") return file;
      const content = yield* readOptional(folder, file.path);
      return { ...file, progress: taskProgress(content ?? "") };
    }),
  );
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
    files: exists ? yield* filesWithProgress(folder) : [],
    recent: log.slice(0, RECENT).map(publicEntry),
    logCount: log.length,
  } satisfies VibeBossMemoryState;
}, failsAs("读取项目记忆失败"));

/**
 * Creates the folder with the default files, copying in a `.codex-memory/`
 * folder when the project has one. Does nothing when the folder is already there.
 */
const ensureLocked = Effect.fn("VibeBossMemory.ensure")(function* (
  root: string,
  source: string,
  author: VibeBossMemoryAuthor,
  imported?: ReturnType<typeof planLegacyImport>,
) {
  const folder = yield* folderOf(root);
  if (yield* isDirectory(folder)) return false;
  const legacy = imported ?? planLegacyImport(yield* readLegacy(root));
  const files = new Map<string, string>(SKELETON);
  for (const file of legacy) files.set(file.path, file.content);

  yield* updateMeta(root, (meta) => ({ ...meta }));
  yield* applyChangeLocked(root, {
    author,
    summary: legacy.length > 0 ? "建立项目记忆，照搬 Codex 旧记忆" : "建立项目记忆",
    source,
    files: [...files].map(([path, content]) => ({ path, content })),
  });
  return true;
}, failsAs("建立项目记忆失败"));

export const ensure = (...args: Parameters<typeof ensureLocked>) =>
  serialized(ensureLocked(...args));

export const readFile = Effect.fn("VibeBossMemory.readFile")(function* (
  root: string,
  input: string,
) {
  const known = classifyPath(input);
  if (typeof known === "string") return yield* fail(known);
  const content = yield* readOptional(yield* folderOf(root), known.path);
  if (content === null) return yield* fail(`没有这份文件：${known.path}`);
  return { path: known.path, content, version: hashOf(content) };
}, failsAs("读取项目记忆失败"));

export const writeFile = Effect.fn("VibeBossMemory.writeFile")(
  function* (
    root: string,
    input: AgentWrite & { readonly createOnly?: boolean },
    by: MemoryWriter & { requireVersion?: boolean },
  ) {
    const known = classifyPath(input.path);
    if (typeof known === "string") return yield* fail(known);
    const folder = yield* folderOf(root);
    const exists = yield* isDirectory(folder);
    const imported = exists ? [] : planLegacyImport(yield* readLegacy(root));
    const initializingSpec = !exists && known.path === DEVELOPMENT_SPEC;
    if (initializingSpec) yield* ensureLocked(root, by.source, "system", imported);
    const before =
      exists || initializingSpec
        ? yield* readOptional(folder, known.path)
        : (imported.find((f) => f.path === known.path)?.content ?? null);
    if (
      by.author === "user" &&
      ((input.expectedVersion !== undefined &&
        (before === null || hashOf(before) !== input.expectedVersion)) ||
        (by.requireVersion &&
          (input.createOnly ? before !== null : input.expectedVersion === undefined)))
    ) {
      return yield* fail("项目记忆已更新，请保留草稿，对照最新内容后再保存。");
    }
    if (input.createOnly && before !== null) {
      if (!exists && !initializingSpec) yield* ensureLocked(root, by.source, "system", imported);
      return { path: known.path, logId: null, version: hashOf(before) };
    }
    const result =
      by.author === "agent"
        ? agentContent(
            known.kind,
            titleOf(known.path),
            before,
            before === null ? null : hashOf(before),
            input,
          )
        : {
            content:
              input.createOnly && known.kind === "task" && !/^#\s+\S/mu.test(input.content ?? "")
                ? `# ${titleOf(known.path)}\n\n${input.content ?? ""}`
                : input.content,
          };
    if (typeof result === "string") return yield* fail(known.path + " 未保存。" + result);
    const content = result.content;
    if (content === undefined) return yield* fail("请填写文件内容。");
    if (
      by.author === "agent" &&
      known.kind !== "decisions" &&
      Buffer.byteLength(content) > MAX_FILE_BYTES
    ) {
      return yield* fail(
        `${known.path} 共 ${Buffer.byteLength(content)} 字节，上限 ${MAX_FILE_BYTES} 字节。请拆分文件或归档旧内容。`,
      );
    }
    if (!exists && !initializingSpec) yield* ensureLocked(root, by.source, "system", imported);
    const created = before === null && known.kind !== "current" && known.kind !== "decisions";
    const entry = yield* applyChangeLocked(root, {
      author: by.author,
      source: by.source,
      summary: `${created ? "新建" : ""}${describePath(known.path, known.kind)}`,
      files: [{ path: known.path, content }],
    });
    yield* markWritten(root, by.threadId);
    return { path: known.path, logId: entry?.id ?? null, version: hashOf(content) };
  },
  serialized,
  failsAs("保存项目记忆失败"),
);

export const deleteSpec = Effect.fn("VibeBossMemory.deleteSpec")(
  function* (root: string, input: string) {
    const known = classifyPath(input);
    if (typeof known === "string") return yield* fail(known);
    if (known.kind !== "spec") return yield* fail("只能删除规范");
    const entry = yield* applyChangeLocked(root, {
      author: "user",
      source: "",
      summary: "删除" + describePath(known.path, known.kind),
      files: [{ path: known.path, content: null }],
    });
    if (!entry) return yield* fail("没有这份规范");
  },
  serialized,
  failsAs("删除规范失败"),
);

/** Moves a finished task to the archive, numbering the name when it is taken. */
export const archiveTask = Effect.fn("VibeBossMemory.archiveTask")(
  function* (root: string, input: string, by: MemoryWriter) {
    const known = classifyPath(input);
    if (typeof known === "string") return yield* fail(known);
    if (known.kind !== "task") return yield* fail("只有任务能归档");
    const folder = yield* folderOf(root);
    const content = yield* readOptional(folder, known.path);
    if (content === null) return yield* fail(`没有这份文件：${known.path}`);
    const name = titleOf(known.path);
    let target = `archive/${name}.md`;
    for (let n = 2; (yield* readOptional(folder, target)) !== null; n += 1) {
      target = `archive/${name}-${n}.md`;
    }
    yield* applyChangeLocked(root, {
      author: by.author,
      source: by.source,
      summary: `归档任务“${name}”`,
      files: [
        { path: target, content },
        { path: known.path, content: null },
      ],
    });
    yield* markWritten(root, by.threadId);
    return { path: target };
  },
  serialized,
  failsAs("归档任务失败"),
);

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
      const now = yield* readOptional(folder, change.path);
      if ((now === null ? null : hashOf(now)) !== change.afterHash) {
        return yield* fail(`${change.path} 之后又改过，不能单独撤销这一条`);
      }
    }
    const fs = yield* FileSystem.FileSystem;
    for (const change of entry.changes) {
      const absolute = path.join(folder, change.path);
      if (change.before === null) yield* fs.remove(absolute);
      else {
        yield* fs.makeDirectory(path.dirname(absolute), { recursive: true });
        yield* atomic(absolute, change.before);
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

// No receipts or initialization here. Explicit reads are safe for members too.
export const overviewData = Effect.fn("ProjectMemory.overviewData")(function* (
  folder: string,
  since?: number,
  strict = false,
) {
  const path = yield* Path.Path;
  const files = since === undefined ? yield* filesWithProgress(folder, strict) : [];
  const specs =
    since === undefined
      ? files.filter((f) => f.kind === "spec")
      : (yield* listMarkdown(path.join(folder, "spec")))
          .filter((f) => Date.parse(f.modifiedAt) >= since)
          .map((f) => ({ path: "spec/" + f.path }));
  const descriptions = yield* Effect.forEach(specs, (f) =>
    Effect.gen(function* () {
      const content = yield* readOptional(folder, f.path);
      return { path: f.path, ...specIntro(content ?? "") };
    }),
  );
  const current = files.some((f) => f.kind === "current")
    ? yield* readOptional(folder, "current.md")
    : null;
  return {
    files,
    descriptions,
    current: current?.trim() === SKELETON[0]![1].trim() || current === OLD_CURRENT ? null : current,
  };
});

export function sections(
  current: string | null,
  tasks: string,
  specs: readonly string[],
  full = true,
) {
  return [
    ...(current?.trim() ? ["现状（current.md）：", current] : []),
    ...(tasks ? ["任务清单：", tasks] : []),
    ...(specs.length ? [full ? "规范清单：" : "规范有新增或改动，相关的重新读。", ...specs] : []),
  ];
}

export function memoryNote(input: {
  readonly folder: string;
  readonly role: MemoryRole;
  readonly full: boolean;
  readonly tasks?: string;
  readonly specs?: ReadonlyArray<string>;
  readonly gaps?: ReadonlyArray<string>;
  readonly current: string | null;
  readonly justCreated: boolean;
  readonly remind?: boolean;
}): string {
  const current = overview(input.current);
  const member = input.role === "member";
  const lines = [
    "<project_memory>",
    `项目记忆在 ${input.folder}，所有智能体共用。`,
    ...sections(
      current.visible + (current.truncated ? "\n现状未送全，请用 project_memory_read 读完。" : ""),
      input.tasks ?? "",
      input.specs ?? [],
      input.full,
    ),
    "先看 current.md 和相关任务，动手前必须读完相关规范全文，不相关的不用读。",
  ];
  if (member) lines.push("成员只读，不修改项目记忆，值得记的结论交回主控。");
  else {
    lines.push("主控只用 project_memory_write 写记忆，任务结束用 project_memory_archive 归档。");
    if (input.justCreated) lines.push("项目记忆刚建好，先读 current.md 再更新。");
    if (input.full)
      lines.push(
        "进度只写 tasks/<名称>.md 的 state 和 summary。现状 current.md 只记跨任务事项，不重复列任务。成员结论由你判断后并入。",
        "用户确认的决定带日期追加到 decisions.md。长期规则和教训写入 spec/，失效时改原文件。需要时用 project_memory_read 搜决策和归档。",
        "不记闲聊、未确认的想法、密钥或代码和 git 已说明的内容。",
        ...(input.gaps ?? []),
      );
    if (input.remind)
      lines.push(
        `这个会话已经 ${REMIND_AFTER} 轮没更新项目记忆了，有新决定、进度或教训就补记，没有就不用写。`,
      );
  }
  return [...lines, "</project_memory>"].join("\n");
}

export type NoteTarget = Omit<Receipt, "scannedAt">;

export const dropNote = Effect.fn("ProjectMemory.dropNote")(
  function* (root: string, threadId: string, role: MemoryRole, attempts: readonly string[]) {
    const key = role === "member" ? "members" : "delivered";
    yield* updateMeta(root, (meta) => {
      const last = meta[key]?.[threadId];
      if (!last || !attempts.includes(last.attemptId)) return meta;
      return {
        ...meta,
        [key]: recent<Receipt>(meta[key], threadId, undefined),
      };
    });
  },
  (effect) => Effect.ignore(effect),
);

const emptyNote = {
  note: "",
  accepted: Effect.void,
  dropped: Effect.void,
  compacted: () => Effect.void,
};
export const promptNote = Effect.fn("VibeBossMemory.promptNote")(
  function* (input: {
    readonly root: string | undefined;
    readonly role: MemoryRole;
    readonly first: boolean;
    readonly source: string;
    readonly threadId: string;
    readonly target: NoteTarget;
    readonly recovered?: boolean;
    readonly afterCompaction?: boolean;
    readonly maxBytes?: number;
  }) {
    const { root, threadId, role, target } = input;
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    if (!path.isAbsolute(stateDir) || root === undefined || !(yield* isDirectory(root)))
      return emptyNote;
    const folder = yield* folderOf(root);
    let justCreated = false;
    if (!(yield* isDirectory(folder))) {
      if (role === "member" || input.afterCompaction) return emptyNote;
      justCreated = yield* ensure(root, input.source, "system");
    }
    const key = role === "member" ? "members" : "delivered";
    let remind = false;
    const meta =
      role === "member" || input.afterCompaction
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
      input.afterCompaction ||
      input.recovered ||
      !previous ||
      previous.providerThreadId !== target.providerThreadId ||
      (previous.nativeThreadId !== null && previous.nativeThreadId !== target.nativeThreadId) ||
      previous.compactionId !== target.compactionId ||
      previous.resetRunId !== target.resetRunId;
    const scannedAt = yield* Clock.currentTimeMillis;
    const { files, descriptions, current } = yield* overviewData(
      folder,
      full ? undefined : previous.scannedAt,
      input.afterCompaction,
    );
    const note = memoryNote({
      folder,
      role,
      full,
      current,
      remind,
      tasks: taskList(files),
      specs: specList(descriptions),
      justCreated: justCreated && !current,
      gaps:
        full && role === "main"
          ? memoryGaps(
              files.filter((f) => f.progress?.state === null).map((f) => f.path),
              descriptions.filter((d) => !d.hasIntro).map((d) => d.path),
              overview(current).truncated,
            )
          : [],
    });
    if (input.maxBytes !== undefined && Buffer.byteLength(note) > input.maxBytes) {
      // No receipt: retry the missing context on the next prompt with room.
      const hint =
        "项目记忆未送全。" +
        (role === "member" ? "成员只读。" : "") +
        "请用 project_memory_read() 读完项目记忆和相关规范后再动手。";
      const short = [
        `<project_memory>\n${hint}\n</project_memory>`,
        hint,
        "未送全，请调 project_memory_read()。",
        "未送全",
      ].find((s) => Buffer.byteLength(s) <= input.maxBytes!);
      return { ...emptyNote, note: short ?? "" };
    }
    const env = yield* Effect.context<
      FileSystem.FileSystem | Path.Path | ServerConfig.ServerConfig
    >();
    const record = (compactionId: string | null, current?: () => boolean) =>
      updateMeta(root, (latest) => {
        if (current && !current()) return latest;
        const last = latest[key]?.[threadId];
        // The SDK can compact before startTurn returns. Its newer receipt wins.
        if (
          !input.afterCompaction &&
          last?.attemptId === target.attemptId &&
          last.nativeThreadId === target.nativeThreadId &&
          last.providerThreadId === target.providerThreadId &&
          last.compactionId !== compactionId &&
          last.scannedAt >= scannedAt
        )
          return latest;
        const receipt: Receipt = {
          ...target,
          compactionId,
          scannedAt,
        };
        return {
          ...latest,
          [key]: recent(latest[key], threadId, receipt),
          sessions:
            latest.sessions +
            (role === "main" && input.first && last?.runId !== target.runId ? 1 : 0),
        };
      }).pipe(Effect.provide(env), Effect.ignore);
    const dropped = dropNote(root, threadId, role, [target.attemptId]).pipe(Effect.provide(env));
    return { note, accepted: record(target.compactionId), dropped, compacted: record };
  },
  Effect.orElseSucceed(() => emptyNote),
);
