import { VibeBossError, type VibeBossKnowledgeScanStatus } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";

import {
  documentIndexSummary,
  getDocumentMetadata,
  getIndexSnapshot,
  readFolder,
} from "./Knowledge.ts";
import { type ScannedFile, verifyDocument } from "./knowledge/Inventory.ts";
import { type KnowledgeIndex, openKnowledgeIndex } from "./KnowledgeIndex.ts";
import { extensionOf, inGeneratedDirectory } from "./KnowledgeNaming.ts";
import { findPoints, readPoint } from "./knowledge/PointSearch.ts";
import { extractBody, isPlainText, supportsBody } from "./KnowledgeText.ts";

const INDEX_FILE = "index.sqlite";
const FOREGROUND_FILES = 60;
const FOREGROUND_MS = 120;
const BACKGROUND_BATCH = 12;
const RETRY_MS = 30_000;
const READ_CHARS = 40_000;

export interface KnowledgeHit {
  readonly path: string;
  readonly file: string;
  readonly location: string;
  readonly text: string;
  readonly cite: string;
}

interface IndexDocument extends ScannedFile {
  readonly fileStamp: string;
  readonly summary: string;
  readonly extension: string;
}

interface IndexWork {
  running: boolean;
  readonly queued: Map<string, IndexDocument>;
  readonly failed: Map<string, { readonly stamp: string; readonly at: number }>;
}

const jobs = new Map<string, IndexWork>();

function workFor(folder: string) {
  const work: IndexWork = jobs.get(folder) ?? {
    running: false,
    queued: new Map(),
    failed: new Map(),
  };
  jobs.delete(folder);
  jobs.set(folder, work);
  if (jobs.size > 4) {
    for (const [key, entry] of jobs) {
      if (key !== folder && !entry.running) {
        jobs.delete(key);
        break;
      }
    }
  }
  return work;
}

const fileName = (file: string) => file.slice(file.lastIndexOf("/") + 1);

const cite = (name: string, location: string) =>
  ["本地", name, location === "概要" ? "" : location].filter((part) => part !== "").join(" · ");

function indexDocument(file: ScannedFile, summary: string): IndexDocument {
  const extension = extensionOf(file.path);
  const stamp = [file.stamp, summary];
  if (extension === "pdf") stamp.push("pdf-1");
  if (extension === "docx" || extension === "pptx") stamp.push("office-symbols-2");
  return {
    ...file,
    fileStamp: file.stamp,
    stamp: JSON.stringify(stamp),
    summary,
    extension,
  };
}

const sqliteBusy = (cause: unknown) =>
  cause instanceof Error &&
  (("errcode" in cause && cause.errcode === 5) ||
    ("code" in cause && cause.code === "SQLITE_BUSY"));

function queryIndex<A>(query: () => A) {
  return Effect.try({
    try: query,
    catch: (cause) =>
      new VibeBossError({
        detail: sqliteBusy(cause)
          ? "知识库索引正忙，请稍后重试。"
          : "读写知识库索引失败，请检查目录和可用空间。",
        cause,
      }),
  }).pipe(
    Effect.retry({
      times: 3,
      schedule: Schedule.exponential("15 millis"),
      while: (error) => sqliteBusy(error.cause),
    }),
  );
}

const withIndex = Effect.fn("VibeBossKnowledgeSearch.withIndex")(function* <A, E, R>(
  folder: string,
  use: (index: KnowledgeIndex) => Effect.Effect<A, E, R>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = path.join(folder, ".vibeboss");
  const error = (cause: unknown) => new VibeBossError({ detail: "打不开知识库检索库。", cause });
  return yield* Effect.acquireUseRelease(
    fs.makeDirectory(directory).pipe(
      Effect.catchIf(
        (cause) => cause.reason._tag === "AlreadyExists",
        () => Effect.void,
      ),
      Effect.mapError(error),
      Effect.andThen(queryIndex(() => openKnowledgeIndex(path.join(directory, INDEX_FILE)))),
    ),
    use,
    (index) => Effect.sync(index.close),
  );
});

const documentWrites = KeyedLock.makeUnsafe<string>();

const updateDocument = Effect.fn("VibeBossKnowledgeSearch.updateDocument")(function* (
  folder: string,
  index: KnowledgeIndex,
  item: IndexDocument,
  work: IndexWork,
) {
  if (yield* queryIndex(() => index.stale([item]).length === 0)) return;
  const before = yield* verifyDocument(folder, item.path);
  if (before.status === "unavailable") {
    work.failed.set(item.path, { stamp: item.stamp, at: yield* Clock.currentTimeMillis });
    return;
  }
  if (before.status !== "found" || before.file.stamp !== item.fileStamp) return;
  const result = yield* extractBody(before.absolute, item.extension, item.size).pipe(Effect.result);
  if (result._tag === "Failure") {
    work.failed.set(item.path, { stamp: item.stamp, at: yield* Clock.currentTimeMillis });
    return;
  }
  const after = yield* verifyDocument(folder, item.path);
  if (after.status === "found" && after.file.stamp === item.fileStamp) {
    yield* queryIndex(() => index.put(item, item.summary, result.success));
    work.failed.delete(item.path);
  }
});

// A direct read can catch up with a background batch. Recheck the stamp after the other writer.
function syncDocument(folder: string, index: KnowledgeIndex, item: IndexDocument, work: IndexWork) {
  return documentWrites.withLock(
    JSON.stringify([folder, item.path]),
    updateDocument(folder, index, item, work),
  );
}

function pendingFiles(
  index: KnowledgeIndex,
  docs: ReadonlyArray<IndexDocument>,
  work: IndexWork,
  now: number,
) {
  const pending = [];
  let failed = 0;
  for (const item of index.stale(docs)) {
    const error = work.failed.get(item.path);
    if (error?.stamp === item.stamp && now - error.at < RETRY_MS) {
      failed++;
    } else {
      pending.push(item);
    }
  }
  return { pending, failed };
}

const runBackground = Effect.fn("VibeBossKnowledgeSearch.runBackground")(function* (
  folder: string,
  work: IndexWork,
  docs: ReadonlyArray<IndexDocument>,
) {
  for (const doc of docs) work.queued.set(doc.path, doc);
  if (work.running || work.queued.size === 0) return;
  work.running = true;
  yield* withIndex(folder, (index) =>
    Effect.gen(function* () {
      while (work.queued.size > 0) {
        const batch: IndexDocument[] = [];
        for (const [path, doc] of work.queued) {
          batch.push(doc);
          work.queued.delete(path);
          if (batch.length >= BACKGROUND_BATCH) break;
        }
        yield* Effect.forEach(batch, (doc) => syncDocument(folder, index, doc, work), {
          concurrency: 2,
          discard: true,
        });
        yield* Effect.yieldNow;
      }
    }),
  ).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        work.running = false;
      }),
    ),
    Effect.ignoreCause({ log: true }),
    Effect.forkDetach,
  );
});

function inCategories(relative: string, categories: ReadonlyArray<string> | null) {
  return categories === null || categories.some((category) => relative.startsWith(`${category}/`));
}

const indexDocuments = new WeakMap<object, ReadonlyArray<IndexDocument>>();
const reconciled = new WeakSet<ReadonlyArray<IndexDocument>>();
const byPath = new WeakMap<ReadonlyArray<IndexDocument>, ReadonlyMap<string, IndexDocument>>();

function documentsByPath(docs: ReadonlyArray<IndexDocument>) {
  const cached = byPath.get(docs);
  if (cached) return cached;
  const paths = new Map(docs.map((doc) => [doc.path, doc]));
  byPath.set(docs, paths);
  return paths;
}

const reconcileMissing = Effect.fn("VibeBossKnowledgeSearch.reconcileMissing")(function* (
  folder: string,
  docs: ReadonlyArray<IndexDocument>,
  index: KnowledgeIndex,
  work: IndexWork,
) {
  if (reconciled.has(docs)) return;
  const present = documentsByPath(docs);
  for (const path of work.failed.keys()) if (!present.has(path)) work.failed.delete(path);
  const omitted = yield* queryIndex(() => index.omitted(present));
  for (let offset = 0; offset < omitted.length; offset += BACKGROUND_BATCH) {
    const batch = omitted.slice(offset, offset + BACKGROUND_BATCH);
    const checks = yield* Effect.forEach(batch, (item) => verifyDocument(folder, item.path), {
      concurrency: 4,
    });
    yield* queryIndex(() =>
      index.forgetMissing(batch.filter((_, i) => checks[i]?.status === "missing")),
    );
  }
  reconciled.add(docs);
});

const buildSnapshot = Effect.fn("VibeBossKnowledgeSearch.buildSnapshot")(function* (force = false) {
  const { state, files, reused } = yield* getIndexSnapshot(force);
  if (state.config.folder === null) {
    return yield* new VibeBossError({ detail: "还没有设置知识库位置。" });
  }
  let docs = indexDocuments.get(state.docs);
  if (!docs) {
    docs = files.map((file, i) => indexDocument(file, documentIndexSummary(state.docs[i]!)));
    indexDocuments.set(state.docs, docs);
  }
  return {
    folder: state.config.folder,
    reused,
    status: state.scanStatus ?? "unavailable",
    docs,
  };
});

/** Warms the changed documents after organizing without making the save wait on extraction. */
export const syncIndex = Effect.fn("VibeBossKnowledgeSearch.syncIndex")(function* () {
  const { folder, docs, status } = yield* buildSnapshot();
  if (status === "unavailable") return;
  const work = workFor(folder);
  const pending = yield* withIndex(folder, (index) =>
    Effect.gen(function* () {
      if (status === "complete") yield* reconcileMissing(folder, docs, index, work);
      const now = yield* Clock.currentTimeMillis;
      return yield* queryIndex(() => pendingFiles(index, docs, work, now).pending);
    }),
  );
  yield* runBackground(folder, work, pending);
});

function renderHits(hits: ReturnType<KnowledgeIndex["search"]>): ReadonlyArray<KnowledgeHit> {
  return hits.map((hit) => {
    const file = fileName(hit.path);
    return {
      path: hit.path,
      file,
      location: hit.location,
      text: hit.text,
      cite: cite(file, hit.location),
    };
  });
}

const requireDocument = Effect.fn("VibeBossKnowledgeSearch.requireDocument")(function* (
  folder: string,
  relative: string,
  categories: ReadonlyArray<string> | null,
) {
  if (!inCategories(relative, categories)) {
    return yield* new VibeBossError({ detail: "该文件不在此会话所选的知识库分类内。" });
  }
  const verified = yield* verifyDocument(folder, relative);
  if (verified.status === "missing") {
    return yield* new VibeBossError({ detail: "在知识库中未找到这个路径。" });
  }
  if (verified.status === "unavailable") {
    return yield* new VibeBossError({ detail: "无法核验该路径。请检查知识库位置和读取权限。" });
  }
  const summary = yield* getDocumentMetadata(folder, verified.file);
  return indexDocument(verified.file, summary);
});

const searchDocument = Effect.fn("VibeBossKnowledgeSearch.searchDocument")(function* (
  query: string,
  limit: number,
  categories: ReadonlyArray<string> | null,
  relative: string,
) {
  const folder = yield* readFolder();
  if (folder === null) return yield* new VibeBossError({ detail: "还没有设置知识库位置。" });
  const item = yield* requireDocument(folder, relative, categories);
  const work = workFor(folder);
  return yield* withIndex(folder, (index) =>
    Effect.gen(function* () {
      yield* syncDocument(folder, index, item, work);
      const now = yield* Clock.currentTimeMillis;
      const { pending, failed } = yield* queryIndex(() => pendingFiles(index, [item], work, now));
      const verified = yield* verifyDocument(folder, item.path);
      if (verified.status !== "found" || verified.file.stamp !== item.fileStamp) {
        return yield* new VibeBossError({ detail: "文件在检索期间已变动，请重新检索。" });
      }
      return yield* queryIndex(() => {
        index.setEligible([item]);
        return {
          results: renderHits(index.search(query, limit, categories, item.path)),
          scanStatus: "complete" as const,
          pending: pending.length,
          failed,
          ...index.coverage(new Map([[item.path, item]])),
        };
      });
    }),
  );
});

const searchSnapshot = Effect.fn("VibeBossKnowledgeSearch.searchSnapshot")(function* (
  { folder, docs, status }: Effect.Success<ReturnType<typeof buildSnapshot>>,
  query: string,
  limit: number,
  categories: ReadonlyArray<string> | null,
) {
  const work = workFor(folder);
  const selected =
    categories === null ? docs : docs.filter((doc) => inCategories(doc.path, categories));
  const response = yield* withIndex(folder, (index) =>
    Effect.gen(function* () {
      if (status === "complete") yield* reconcileMissing(folder, docs, index, work);
      const now = yield* Clock.currentTimeMillis;
      const initial = yield* queryIndex(() => pendingFiles(index, selected, work, now));
      const { pending } = initial;
      let count = 0;
      for (const doc of pending) {
        if (count >= FOREGROUND_FILES || (yield* Clock.currentTimeMillis) - now >= FOREGROUND_MS)
          break;
        if (!isPlainText(doc.extension) && supportsBody(doc.extension, doc.size)) continue;
        yield* syncDocument(folder, index, doc, work);
        count++;
      }
      const checkedAt = yield* Clock.currentTimeMillis;
      const known = documentsByPath(selected);
      const { remaining, hits, coverage } = yield* queryIndex(() => {
        const remaining = count === 0 ? initial : pendingFiles(index, selected, work, checkedAt);
        if (status !== "complete" || remaining.pending.length > 0 || remaining.failed > 0)
          index.setEligible(selected);
        return {
          remaining,
          hits: index.search(query, limit, categories),
          coverage: index.coverage(known),
        };
      });
      const checks = yield* Effect.forEach(
        new Set(hits.map((hit) => hit.path)),
        (path) => verifyDocument(folder, path),
        { concurrency: 4 },
      );
      const verified = new Set(
        checks.flatMap((check) =>
          check.status === "found" && check.file.stamp === known.get(check.file.path)?.fileStamp
            ? [check.file.path]
            : [],
        ),
      );
      const scanStatus: VibeBossKnowledgeScanStatus =
        status === "complete" && verified.size !== checks.length ? "partial" : status;
      return {
        results: renderHits(hits.filter((hit) => verified.has(hit.path))),
        scanStatus,
        pending: remaining.pending.length,
        failed: remaining.failed,
        ...coverage,
        remaining: remaining.pending,
        changedDuringQuery: verified.size !== checks.length,
      };
    }),
  );
  return response;
});

const confirmedMiss = new WeakSet<ReadonlyArray<IndexDocument>>();
const unavailable = {
  results: [],
  scanStatus: "unavailable",
  pending: 0,
  failed: 0,
  metadataOnly: 0,
  truncated: 0,
} as const;

const originalPassages = Effect.fn("VibeBossKnowledgeSearch.originalPassages")(function* (
  query: string,
  limit: number,
  categories: ReadonlyArray<string> | null,
  relative?: string,
) {
  if (query.trim() === "") return yield* new VibeBossError({ detail: "请提供要检索的关键词。" });
  if (relative !== undefined) return yield* searchDocument(query, limit, categories, relative);
  const snapshot = yield* buildSnapshot();
  if (snapshot.status === "unavailable") return unavailable;
  const first = yield* searchSnapshot(snapshot, query, limit, categories);
  // A notification can arrive after the query. Confirm a miss once per unchanged short-lived inventory.
  const confirm =
    snapshot.reused &&
    (first.changedDuringQuery ||
      (!confirmedMiss.has(snapshot.docs) &&
        first.results.length === 0 &&
        first.pending === 0 &&
        first.failed === 0 &&
        first.scanStatus === "complete"));
  const finalSnapshot = confirm ? yield* buildSnapshot(true) : snapshot;
  if (finalSnapshot.folder !== snapshot.folder)
    return yield* new VibeBossError({ detail: "知识库位置已变更，请重新检索。" });
  if (finalSnapshot.status === "unavailable") return unavailable;
  const {
    remaining,
    changedDuringQuery: _,
    ...result
  } = confirm ? yield* searchSnapshot(finalSnapshot, query, limit, categories) : first;
  if (
    (confirm || !snapshot.reused) &&
    result.results.length === 0 &&
    !result.failed &&
    !result.pending &&
    result.scanStatus === "complete"
  )
    confirmedMiss.add(finalSnapshot.docs);
  yield* runBackground(finalSnapshot.folder, workFor(finalSnapshot.folder), remaining);
  return result;
});

export const searchPassages = Effect.fn("VibeBossKnowledgeSearch.searchPassages")(function* (
  query: string,
  limit: number,
  categories: ReadonlyArray<string> | null,
  relative?: string,
) {
  if (query.trim() === "") return yield* new VibeBossError({ detail: "请提供要检索的关键词。" });
  if (relative !== undefined && !inGeneratedDirectory(relative))
    return yield* originalPassages(query, limit, categories, relative);
  if (relative !== undefined) {
    const results = yield* findPoints(query, limit, categories, relative);
    if (!results.length) yield* readPoint(relative, categories);
    return {
      results,
      scanStatus: "complete" as const,
      pending: 0,
      failed: 0,
      metadataOnly: 0,
      truncated: 0,
    };
  }
  const original = yield* originalPassages(query, limit, categories);
  const hits = yield* findPoints(query, limit, categories).pipe(Effect.result);
  if (hits._tag === "Failure") return { ...original, failed: original.failed + 1 };
  return { ...original, results: [...hits.success, ...original.results].slice(0, limit) };
});

export const readDocument = Effect.fn("VibeBossKnowledgeSearch.readDocument")(function* (
  relative: string,
  categories: ReadonlyArray<string> | null,
) {
  if (inGeneratedDirectory(relative)) return yield* readPoint(relative, categories);
  const folder = yield* readFolder();
  if (folder === null) return yield* new VibeBossError({ detail: "还没有设置知识库位置。" });
  const item = yield* requireDocument(folder, relative, categories);
  if (!supportsBody(item.extension, item.size)) {
    return yield* new VibeBossError({ detail: "已找到文件，但此格式或大小不支持提取正文。" });
  }
  const { passages, limited } = yield* withIndex(folder, (index) =>
    Effect.gen(function* () {
      yield* syncDocument(folder, index, item, workFor(folder));
      if (yield* queryIndex(() => index.stale([item]).length !== 0)) {
        return yield* new VibeBossError({ detail: "文件已找到，但未能读取当前正文。" });
      }
      return yield* queryIndex(() => ({
        passages: index.read(item.path),
        limited: index.coverage(new Map([[item.path, item]])).truncated > 0,
      }));
    }),
  );
  const verified = yield* verifyDocument(folder, item.path);
  if (verified.status !== "found" || verified.file.stamp !== item.fileStamp) {
    return yield* new VibeBossError({ detail: "文件在读取期间已变动，请重新读取。" });
  }
  if (item.extension === "pdf" && !passages.some((p) => p.location !== "概要")) {
    return yield* new VibeBossError({ detail: "PDF 未提取到可读文字，暂不支持扫描件和加密 PDF。" });
  }
  let text = "";
  let location = "";
  let firstPage = "";
  let lastPage = "";
  for (const passage of passages) {
    if (passage.location === "概要" && (item.summary === "" || item.extension === "pdf")) continue;
    if (item.extension === "pdf" && text.length < READ_CHARS) {
      firstPage ||= passage.location;
      lastPage = passage.location;
    }
    if (passage.location !== location) {
      location = passage.location;
      text += `\n\n## ${location}\n`;
    }
    text += `${passage.text}\n`;
  }
  const trimmed = text.trim();
  if (trimmed === "") return yield* new VibeBossError({ detail: "已找到文件，未提取到可读正文。" });
  const file = fileName(item.path);
  return {
    path: item.path,
    file,
    text: trimmed.slice(0, READ_CHARS),
    truncated: limited || trimmed.length > READ_CHARS,
    cite: cite(file, firstPage === lastPage ? firstPage : `${firstPage}至${lastPage}`),
  };
});
