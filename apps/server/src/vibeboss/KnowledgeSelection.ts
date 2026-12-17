// VibeBoss: which conversations load the knowledge base. The choice is per conversation, with a
// per-project default for new ones. A loaded conversation's agent gets a short note with each
// prompt pointing it at the index file; nothing from the knowledge base is sent ahead of time.
import type {
  VibeBossKnowledgeSelection,
  VibeBossKnowledgeSelectionInput,
  VibeBossKnowledgeSelectionState,
  VibeBossKnowledgeSetSelectionInput,
} from "@t3tools/contracts";
import {
  VibeBossError,
  VibeBossKnowledgeSelection as VibeBossKnowledgeSelectionSchema,
} from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import { readFolder } from "./Knowledge.ts";
import { directoryStamp } from "./knowledge/Inventory.ts";
import { addedLibraries, cloudNote, pluginInstructions } from "./KnowledgeCloud.ts";
import { DEFAULT_CATEGORIES, GENERATED_DIR, INDEX_FILE } from "./KnowledgeNaming.ts";

const serialize = Semaphore.makeUnsafe(1).withPermits(1);
export const withSelectionLock = serialize;
const OFF: VibeBossKnowledgeSelection = { enabled: false, categories: null };

const Store = Schema.Struct({
  version: Schema.Literal(1),
  threads: Schema.Record(Schema.String, VibeBossKnowledgeSelectionSchema),
  projects: Schema.Record(Schema.String, VibeBossKnowledgeSelectionSchema),
});
type Store = typeof Store.Type;

const decodeStore = Schema.decodeUnknownOption(Schema.fromJsonString(Store));
const encodeStore = Schema.encodeEffect(Schema.fromJsonString(Store));

const storePath = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  return path.join(config.stateDir, "vibeboss", "knowledge-selections.json");
});

const empty: Store = { version: 1, threads: {}, projects: {} };
const loadStore = Effect.fn("VibeBossKnowledgeSelection.loadStore")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const raw = yield* fs.readFileString(yield* storePath).pipe(
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.succeed(null),
    ),
    Effect.mapError((cause) => new VibeBossError({ detail: "读取知识库选择失败", cause })),
  );
  if (raw === null) return empty;
  const decoded = decodeStore(raw);
  if (Option.isNone(decoded))
    return yield* new VibeBossError({ detail: "知识库选择文件损坏，未覆盖原记录。" });
  return decoded.value;
});

type SelectionChanged = (scope: VibeBossKnowledgeSelectionInput) => boolean;
type Listener = (changed: SelectionChanged) => Effect.Effect<void>;
const listeners = new Set<Listener>();
export const watchSelection = (listener: Listener) =>
  Effect.acquireRelease(
    Effect.sync(() => listeners.add(listener)),
    () => Effect.sync(() => listeners.delete(listener)),
  );

function sameSelection(left: VibeBossKnowledgeSelection, right: VibeBossKnowledgeSelection) {
  if (left.enabled !== right.enabled) return false;
  const leftCloud = left.cloud ?? [];
  const rightCloud = right.cloud ?? [];
  if (leftCloud.length !== rightCloud.length || !leftCloud.every((id) => rightCloud.includes(id))) {
    return false;
  }
  if (left.categories === null || right.categories === null) {
    return left.categories === right.categories;
  }
  return (
    left.categories.length === right.categories.length &&
    left.categories.every((category) => right.categories!.includes(category))
  );
}

function resolve(store: Store, input: VibeBossKnowledgeSelectionInput) {
  const projectDefault = input.projectId === null ? undefined : store.projects[input.projectId];
  return {
    selection: store.threads[input.threadId] ?? projectDefault ?? OFF,
    projectDefault: projectDefault ?? OFF,
  };
}

const categoryCache = new WeakMap<
  FileSystem.FileSystem,
  {
    readonly folder: string;
    readonly stamp: string;
    readonly categories: ReadonlyArray<string>;
  }
>();

export const listCategories = Effect.fn("VibeBossKnowledgeSelection.listCategories")(function* (
  folder: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const info = yield* fs.stat(folder).pipe(Effect.option);
  if (Option.isNone(info)) return DEFAULT_CATEGORIES;
  const stamp = directoryStamp(info.value);
  const cached = categoryCache.get(fs);
  if (cached?.folder === folder && cached.stamp === stamp) return cached.categories;
  const entries = yield* fs.readDirectoryEntries(folder).pipe(Effect.option);
  if (Option.isNone(entries)) return DEFAULT_CATEGORIES;
  const folders = entries.value
    .filter(
      (entry) =>
        entry.type === "Directory" && entry.name !== GENERATED_DIR && !entry.name.startsWith("."),
    )
    .map((entry) => entry.name)
    .sort((left, right) => left.localeCompare(right));
  const categories = [...new Set([...DEFAULT_CATEGORIES, ...folders])];
  categoryCache.set(fs, { folder, stamp, categories });
  return categories;
});

const buildState = Effect.fn("VibeBossKnowledgeSelection.buildState")(function* (
  store: Store,
  input: VibeBossKnowledgeSelectionInput,
) {
  const folder = yield* readFolder();
  const { selection, projectDefault } = resolve(store, input);
  const state: VibeBossKnowledgeSelectionState = {
    available: folder !== null,
    selection,
    isProjectDefault: sameSelection(selection, projectDefault),
    categories:
      folder === null || (!selection.enabled && input.includeCategories === false)
        ? []
        : yield* listCategories(folder),
    cloudLibraries: yield* addedLibraries(),
  };
  return state;
});

export const getSelection = Effect.fn("VibeBossKnowledgeSelection.getSelection")(function* (
  input: VibeBossKnowledgeSelectionInput,
) {
  return yield* buildState(yield* loadStore().pipe(Effect.orElseSucceed(() => empty)), input);
});

export const setSelection = Effect.fn("VibeBossKnowledgeSelection.setSelection")(function* (
  input: VibeBossKnowledgeSetSelectionInput,
) {
  const file = yield* storePath;
  const before = yield* loadStore();
  const store: Store = {
    version: 1,
    threads: { ...before.threads, [input.threadId]: input.selection },
    projects:
      input.asProjectDefault === true && input.projectId !== null
        ? { ...before.projects, [input.projectId]: input.selection }
        : before.projects,
  };
  const fail = (cause: unknown) => new VibeBossError({ detail: "保存知识库选择失败", cause });
  const json = yield* encodeStore(store).pipe(Effect.mapError(fail));
  yield* writeFileStringAtomically({ filePath: file, contents: `${json}\n` }).pipe(
    Effect.mapError(fail),
  );
  // An explicit choice, even one equal to the old project default, stays independent.
  const changed: SelectionChanged = (scope) =>
    !sameSelection(resolve(before, scope).selection, resolve(store, scope).selection);
  yield* Effect.forEach(listeners, (listener) => listener(changed), { discard: true });
  return yield* buildState(store, input);
}, serialize);

/** Only an enabled local selection may carry the all-categories sentinel into search. */
export const localAccess = Effect.fn("VibeBossKnowledgeSelection.localAccess")(
  function* (input: VibeBossKnowledgeSelectionInput) {
    const { selection } = resolve(yield* loadStore(), input);
    if (!selection.enabled || selection.categories?.length === 0) return null;
    const folder = yield* readFolder();
    return folder === null ? null : { folder, categories: selection.categories };
  },
  Effect.orElseSucceed(() => null),
);

/** What a loaded conversation's agent is told; pure so the wording can be tested. */
export function knowledgeNote(
  folder: string,
  indexPath: string,
  categories: ReadonlyArray<string> | null,
): string {
  return [
    "<knowledge_base>",
    `用户为这个会话加载了知识库，位置：${folder}`,
    "需要查资料、找文件或引用已有材料时，用 knowledge_search 工具搜（它能读到文本型 PDF、PPT、Word、Excel 的正文，并给出在第几页或哪一节），片段不够再用 knowledge_read 读全文。和当前问题无关时不用搜。",
    "回答里用到知识库内容时，在那句话后面标出来源，照工具返回的 cite 写，例如（本地 · 文件名 · 第 3 页）。",
    "没有匹配片段时，说明本次未查到。如果文件仍待索引、读取失败或扫描未完成，说明范围并可继续查，不能判断库里没有。用户给了文件的相对路径时，直接用 knowledge_read 核验。不要凭印象补全。",
    categories === null
      ? `没有这两个工具时，改读索引 ${indexPath}，再按路径打开原文件。`
      : "没有这两个工具时，只打开以下分类目录内的原文件。",
    categories === null ? "" : `这次只用这些分类里的资料：${categories.join("、")}。`,
    "同一主题有多个版本时，用户没点名就用最新的一版，并说明用的是哪一版。",
    "</knowledge_base>",
  ]
    .filter((line) => line !== "")
    .join("\n");
}

/** The note for one conversation's next prompt, or "" when it loads no knowledge. */
export const promptNote = Effect.fn("VibeBossKnowledgeSelection.promptNote")(
  function* (input: VibeBossKnowledgeSelectionInput) {
    const path = yield* Path.Path;
    const { selection } = resolve(yield* loadStore(), input);
    if (!selection.enabled) return "";
    const chosen = selection.cloud ?? [];
    const cloud = cloudNote(
      (yield* addedLibraries()).filter(
        (library) => library.status === "ready" && chosen.includes(library.id),
      ),
      yield* pluginInstructions(),
    );
    const folder = yield* readFolder();
    const local =
      folder === null || (selection.categories !== null && selection.categories.length === 0)
        ? ""
        : knowledgeNote(folder, path.join(folder, INDEX_FILE), selection.categories);
    return [local, cloud].filter((part) => part !== "").join("\n\n");
  },
  Effect.orElseSucceed(() => ""),
);
