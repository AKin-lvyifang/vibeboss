// VibeBoss: cloud knowledge sources used beside the local folder. VibeBoss never reads them; agents
// reach them with their own MCP tools. A source is a link the user pasted, or a library listed by an
// installed knowledge plugin: a manifest that teaches agents one service's tools.
import type {
  VibeBossKnowledgeCloudCatalogInput,
  VibeBossKnowledgeCloudCatalogResult,
  VibeBossKnowledgeCloudLibrary,
  VibeBossKnowledgeCloudPrepareInput,
  VibeBossKnowledgeCloudSaveInput,
  VibeBossKnowledgeCloudState,
  VibeBossKnowledgePlugin,
} from "@t3tools/contracts";
import {
  VibeBossError,
  VibeBossKnowledgeCloudLibrary as CloudLibrarySchema,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import { readFolder } from "./Knowledge.ts";

export const PLUGIN_MANIFEST = "vibeboss-knowledge-plugin.json";
const CATALOG_PAGE = 20;

const Store = Schema.Struct({
  libraries: Schema.Array(CloudLibrarySchema),
});
type Store = typeof Store.Type;
const EMPTY: Store = { libraries: [] };

/** What a plugin folder's manifest holds; agent-facing text is the plugin author's own. */
const Manifest = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.optional(Schema.String),
  consoleUrl: Schema.optional(Schema.String),
  /** Which tool lists the service's libraries, and how to page through it. */
  listInstructions: Schema.String,
  /** Which tool searches a library and reads a document, and how to pass the library ID. */
  searchInstructions: Schema.String,
});
type Manifest = typeof Manifest.Type;

const decodeStore = Schema.decodeUnknownOption(Schema.fromJsonString(Store));
const encodeStore = Schema.encodeEffect(Schema.fromJsonString(Store));
const decodeManifest = Schema.decodeUnknownOption(Schema.fromJsonString(Manifest));
const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

const PLUGIN_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

const paths = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  const dir = path.join(config.stateDir, "vibeboss");
  return {
    store: path.join(dir, "knowledge-cloud.json"),
    plugins: path.join(dir, "knowledge-plugins"),
  };
});

const fail = (detail: string) => (cause: unknown) => new VibeBossError({ detail, cause });

const readJson = Effect.fn("VibeBossKnowledgeCloud.readJson")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const raw = yield* fs.readFileString(file).pipe(Effect.option);
  return Option.isNone(raw) ? Option.none<unknown>() : decodeJson(raw.value);
});

const loadStore = Effect.fn("VibeBossKnowledgeCloud.loadStore")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const raw = yield* fs.readFileString((yield* paths).store).pipe(Effect.option);
  return Option.isNone(raw) ? EMPTY : Option.getOrElse(decodeStore(raw.value), () => EMPTY);
});

const writeStore = Effect.fn("VibeBossKnowledgeCloud.writeStore")(function* (store: Store) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = (yield* paths).store;
  const json = yield* encodeStore(store).pipe(Effect.mapError(fail("保存云端知识库设置失败")));
  yield* fs
    .makeDirectory(path.dirname(file), { recursive: true })
    .pipe(
      Effect.andThen(fs.writeFileString(file, `${json}\n`)),
      Effect.mapError(fail("保存云端知识库设置失败")),
    );
});

const text = (value: unknown) => (typeof value === "string" ? value : "");

/** One catalog entry as the listing agent wrote it, in the shape `catalogPrompt` asks for. */
export function catalogLibrary(
  entry: unknown,
  source: string,
): VibeBossKnowledgeCloudLibrary | null {
  if (entry === null || typeof entry !== "object") return null;
  const id = text(Reflect.get(entry, "id"));
  const name = text(Reflect.get(entry, "name"));
  if (id === "" || name === "") return null;
  return {
    id,
    name,
    description: text(Reflect.get(entry, "description")),
    url: text(Reflect.get(entry, "url")) || null,
    source,
    status:
      Reflect.get(entry, "ready") === true
        ? "ready"
        : Reflect.get(entry, "building") === true
          ? "building"
          : "empty",
  };
}

const catalogFile = Effect.fn("VibeBossKnowledgeCloud.catalogFile")(function* (pluginId: string) {
  const path = yield* Path.Path;
  return path.join((yield* paths).plugins, pluginId, "catalog.json");
});

const loadCatalog = Effect.fn("VibeBossKnowledgeCloud.loadCatalog")(function* (pluginId: string) {
  const json = yield* readJson(yield* catalogFile(pluginId));
  if (Option.isNone(json) || json.value === null || typeof json.value !== "object") {
    return { updatedAt: null as string | null, items: [] as Array<VibeBossKnowledgeCloudLibrary> };
  }
  const raw: unknown = Reflect.get(json.value, "items");
  const items = (Array.isArray(raw) ? raw : []).flatMap((entry) => {
    const library = catalogLibrary(entry, pluginId);
    return library === null ? [] : [library];
  });
  return { updatedAt: text(Reflect.get(json.value, "updatedAt")) || null, items };
});

const loadManifests = Effect.fn("VibeBossKnowledgeCloud.loadManifests")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = (yield* paths).plugins;
  const names = yield* fs.readDirectory(dir).pipe(Effect.orElseSucceed(() => []));
  const manifests: Array<Manifest> = [];
  for (const name of [...names].toSorted()) {
    const raw = yield* fs.readFileString(path.join(dir, name, PLUGIN_MANIFEST)).pipe(Effect.option);
    if (Option.isNone(raw)) continue;
    const manifest = decodeManifest(raw.value);
    if (Option.isSome(manifest) && manifest.value.id === name) manifests.push(manifest.value);
  }
  return manifests;
});

const feishuFolderUrl = Effect.fn("VibeBossKnowledgeCloud.feishuFolderUrl")(function* () {
  const path = yield* Path.Path;
  const folder = yield* readFolder();
  if (folder === null) return null;
  const json = yield* readJson(path.join(folder, ".vibeboss", "feishu-root.json"));
  return Option.isSome(json) && json.value !== null && typeof json.value === "object"
    ? text(Reflect.get(json.value, "url")) || null
    : null;
});

const buildState = Effect.fn("VibeBossKnowledgeCloud.buildState")(function* (store: Store) {
  const manifests = yield* loadManifests();
  const plugins: Array<VibeBossKnowledgePlugin> = [];
  // A plugin's catalog knows a library's latest build state; what the user saved may be days old.
  const fresh = new Map<string, VibeBossKnowledgeCloudLibrary>();
  for (const manifest of manifests) {
    const catalog = yield* loadCatalog(manifest.id);
    for (const item of catalog.items) fresh.set(`${manifest.id}\n${item.id}`, item);
    plugins.push({
      id: manifest.id,
      name: manifest.name,
      description: manifest.description ?? "",
      consoleUrl: manifest.consoleUrl ?? null,
      catalogTotal: catalog.items.length,
      catalogUpdatedAt: catalog.updatedAt,
    });
  }
  const installed = new Set(manifests.map((manifest) => manifest.id));
  const state: VibeBossKnowledgeCloudState = {
    // A plugin library stays saved after its plugin is removed, but is offered only with it.
    libraries: store.libraries
      .filter((library) => (library.source ? installed.has(library.source) : !!library.url))
      .map((library) => fresh.get(`${library.source ?? ""}\n${library.id}`) ?? library),
    plugins,
    feishuFolderUrl: yield* feishuFolderUrl(),
  };
  return state;
});

export const getCloudState = Effect.fn("VibeBossKnowledgeCloud.getState")(function* () {
  return yield* buildState(yield* loadStore());
});

/** The sources the user added, for the composer's menu and the prompt note. */
export const addedLibraries = Effect.fn("VibeBossKnowledgeCloud.addedLibraries")(
  function* () {
    return (yield* getCloudState()).libraries;
  },
  Effect.orElseSucceed((): ReadonlyArray<VibeBossKnowledgeCloudLibrary> => []),
);

export const saveCloud = Effect.fn("VibeBossKnowledgeCloud.save")(function* (
  input: VibeBossKnowledgeCloudSaveInput,
) {
  const kept = (yield* loadStore()).libraries;
  const shown = new Set((yield* getCloudState()).libraries.map(libraryKey));
  // Libraries of a removed plugin are hidden, not dropped; reinstalling brings them back.
  const store: Store = {
    libraries: [...kept.filter((library) => !shown.has(libraryKey(library))), ...input.libraries],
  };
  yield* writeStore(store);
  return yield* buildState(store);
});

const libraryKey = (library: VibeBossKnowledgeCloudLibrary) =>
  `${library.source ?? ""}\n${library.id}`;

/** Copies a plugin folder's manifest in, replacing an installed plugin with the same ID. */
export const installPlugin = Effect.fn("VibeBossKnowledgeCloud.installPlugin")(function* (
  folder: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const raw = yield* fs
    .readFileString(path.join(folder, PLUGIN_MANIFEST))
    .pipe(Effect.mapError(fail(`这个文件夹里没有 ${PLUGIN_MANIFEST}，不是知识库插件。`)));
  const manifest = decodeManifest(raw);
  if (Option.isNone(manifest) || !PLUGIN_ID.test(manifest.value.id)) {
    return yield* new VibeBossError({ detail: `${PLUGIN_MANIFEST} 的格式不对，无法安装。` });
  }
  const target = path.join((yield* paths).plugins, manifest.value.id);
  yield* fs
    .makeDirectory(target, { recursive: true })
    .pipe(
      Effect.andThen(fs.writeFileString(path.join(target, PLUGIN_MANIFEST), raw)),
      Effect.mapError(fail("安装知识库插件失败")),
    );
  return yield* getCloudState();
});

export const removePlugin = Effect.fn("VibeBossKnowledgeCloud.removePlugin")(function* (
  id: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (!PLUGIN_ID.test(id)) return yield* new VibeBossError({ detail: "插件 ID 不对。" });
  yield* fs
    .remove(path.join((yield* paths).plugins, id), { recursive: true, force: true })
    .pipe(Effect.mapError(fail("移除知识库插件失败")));
  return yield* getCloudState();
});

export const searchCatalog = Effect.fn("VibeBossKnowledgeCloud.searchCatalog")(function* (
  input: VibeBossKnowledgeCloudCatalogInput,
) {
  const catalog = PLUGIN_ID.test(input.pluginId)
    ? yield* loadCatalog(input.pluginId)
    : { items: [] as Array<VibeBossKnowledgeCloudLibrary> };
  const query = input.query.trim().toLowerCase();
  const matches = catalog.items.filter(
    (item) =>
      (!input.onlyReady || item.status === "ready") &&
      (query === "" || `${item.name} ${item.description} ${item.id}`.toLowerCase().includes(query)),
  );
  const result: VibeBossKnowledgeCloudCatalogResult = {
    total: catalog.items.length,
    matched: matches.length,
    items: matches.slice(0, CATALOG_PAGE),
  };
  return result;
});

/**
 * The first message of a conversation that either has an agent list a plugin's libraries into its
 * catalog, or checks whether the agent's tools can read one source.
 */
export const prepareCatalog = Effect.fn("VibeBossKnowledgeCloud.prepareCatalog")(function* (
  input: VibeBossKnowledgeCloudPrepareInput,
) {
  if (input.check !== undefined) {
    const manifest = input.check.source
      ? (yield* loadManifests()).find((item) => item.id === input.check?.source)
      : undefined;
    return { prompt: checkPrompt(input.check, manifest) };
  }
  const manifest = (yield* loadManifests()).find((item) => item.id === input.pluginId);
  if (manifest === undefined) {
    return yield* new VibeBossError({ detail: "没有找到这个知识库插件，请重新安装。" });
  }
  const file = yield* catalogFile(manifest.id);
  return {
    prompt: [
      `List every knowledge library you can reach in ${manifest.name}.`,
      manifest.listInstructions,
      `Then write ${file} as one JSON object: {"updatedAt": "<current time, ISO 8601>", "items": [...]}, one item per library: {"id": the ID its tools use, "name", "description", "url": a link or null, "ready": true if it can be searched now, "building": true if it is still being built}. Keep every library; do not summarize or skip any.`,
      "Reply only with how many libraries you found and how many are ready. If the tools are missing or ask you to sign in, say so and stop.",
    ].join("\n\n"),
  };
});

function checkPrompt(library: VibeBossKnowledgeCloudLibrary, manifest: Manifest | undefined) {
  return [
    `Check whether your tools can read this knowledge source: ${library.name}${library.url ? ` (${library.url})` : ""}${manifest ? ` in ${manifest.name}, ID ${library.id}` : ""}.`,
    manifest
      ? manifest.searchInstructions
      : "Use whatever MCP tools you have that can open it, for example a Feishu/Lark docs MCP for a Feishu folder or wiki space.",
    "Try one small read or search, then tell me in two or three sentences whether it works and what you saw. If no tool can reach it, say which MCP server I should connect and how to sign in, then stop.",
  ].join("\n\n");
}

/** What a conversation that also uses cloud sources is told, after the local part. */
export function cloudNote(
  libraries: ReadonlyArray<VibeBossKnowledgeCloudLibrary>,
  plugins: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly searchInstructions: string;
  }>,
): string {
  if (libraries.length === 0) return "";
  const lines = [
    "<cloud_knowledge_bases>",
    "This conversation also loads these cloud knowledge sources:",
  ];
  for (const plugin of plugins) {
    const own = libraries.filter((library) => library.source === plugin.id);
    if (own.length === 0) continue;
    lines.push("", `In ${plugin.name}: ${plugin.searchInstructions}`);
    for (const library of own) {
      lines.push(
        `- ${library.name} (ID ${library.id})${library.description ? `: ${library.description}` : ""}`,
      );
    }
  }
  const links = libraries.filter((library) => !library.source);
  if (links.length > 0) {
    lines.push(
      "",
      "Links: read these with whatever MCP tools you have that can open them (for example a Feishu/Lark docs MCP for a Feishu folder or wiki space).",
    );
    for (const library of links) {
      lines.push(
        `- ${library.name}: ${library.url ?? ""}${library.description ? ` (${library.description})` : ""}`,
      );
    }
  }
  lines.push(
    "",
    "Search only inside the sources listed above. Local material still uses knowledge_search.",
    "When you use cloud content, cite it after the sentence as (source name · document title).",
    "If no tool can reach a source, tell the user it is unavailable this time and use local material only.",
    "</cloud_knowledge_bases>",
  );
  return lines.join("\n");
}

/** The installed plugins' search instructions, for `cloudNote`. */
export const pluginInstructions = Effect.fn("VibeBossKnowledgeCloud.pluginInstructions")(
  function* () {
    return (yield* loadManifests()).map((manifest) => ({
      id: manifest.id,
      name: manifest.name,
      searchInstructions: manifest.searchInstructions,
    }));
  },
  Effect.orElseSucceed(
    (): ReadonlyArray<{ id: string; name: string; searchInstructions: string }> => [],
  ),
);
