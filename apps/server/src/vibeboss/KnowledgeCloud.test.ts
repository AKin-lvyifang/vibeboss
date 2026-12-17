import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import {
  catalogLibrary,
  getCloudState,
  installPlugin,
  PLUGIN_MANIFEST,
  prepareCatalog,
  removePlugin,
  saveCloud,
  searchCatalog,
} from "./KnowledgeCloud.ts";
import { promptNote, setSelection } from "./KnowledgeSelection.ts";

it("reads a catalog entry the way the listing agent writes it", () => {
  assert.deepStrictEqual(
    catalogLibrary(
      { id: "kb-1", name: "Specs", description: "Call chains", building: true },
      "acme",
    ),
    {
      id: "kb-1",
      name: "Specs",
      description: "Call chains",
      url: null,
      source: "acme",
      status: "building",
    },
  );
  assert.strictEqual(catalogLibrary({ name: "No ID" }, "acme"), null);
});

it.effect("links work without plugins; plugin libraries need their plugin installed", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "vibeboss-cloud-" });
    const pluginDir = yield* fs.makeTempDirectoryScoped({ prefix: "vibeboss-plugin-" });
    const run = <A, E>(
      effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | ServerConfig.ServerConfig>,
    ) =>
      effect.pipe(
        Effect.provideService(ServerConfig.ServerConfig, {
          stateDir,
        } as unknown as ServerConfig.ServerConfig["Service"]),
      );

    const link = {
      id: "https://example.feishu.cn/drive/folder/abc",
      name: "Team docs",
      description: "",
      url: "https://example.feishu.cn/drive/folder/abc",
      status: "ready" as const,
    };
    const empty = yield* run(getCloudState());
    assert.deepStrictEqual(empty.plugins, []);
    yield* run(saveCloud({ libraries: [link] }));

    const notPlugin = yield* run(installPlugin(pluginDir).pipe(Effect.flip));
    assert.include(notPlugin.detail, PLUGIN_MANIFEST);

    yield* fs.writeFileString(
      path.join(pluginDir, PLUGIN_MANIFEST),
      JSON.stringify({
        id: "acme",
        name: "Acme KB",
        consoleUrl: "https://kb.example.com/admin",
        listInstructions: "Use acme_list with limit 100 and page through every page.",
        searchInstructions: "Use acme_search with knowledgeIds set to the IDs below.",
      }),
    );
    const installed = yield* run(installPlugin(pluginDir));
    assert.deepStrictEqual(
      installed.plugins.map((plugin) => [plugin.id, plugin.consoleUrl, plugin.catalogUpdatedAt]),
      [["acme", "https://kb.example.com/admin", null]],
    );

    const task = yield* run(prepareCatalog({ pluginId: "acme" }));
    assert.include(task.prompt, "acme_list");
    const catalogPath = path.join(
      stateDir,
      "vibeboss",
      "knowledge-plugins",
      "acme",
      "catalog.json",
    );
    assert.include(task.prompt, catalogPath);
    yield* fs.writeFileString(
      catalogPath,
      JSON.stringify({
        updatedAt: "2026-11-30T00:00:00.000Z",
        items: [
          { id: "kb-1", name: "Specs", description: "Call chains", ready: true },
          { id: "kb-2", name: "Drafts", description: "", ready: false },
          { broken: true },
        ],
      }),
    );
    const found = yield* run(searchCatalog({ pluginId: "acme", query: "spec", onlyReady: true }));
    assert.strictEqual(found.total, 2);
    assert.deepStrictEqual(
      found.items.map((item) => item.id),
      ["kb-1"],
    );

    const saved = yield* run(
      saveCloud({
        libraries: [
          link,
          { id: "kb-1", name: "Old name", description: "", source: "acme", status: "empty" },
        ],
      }),
    );
    // The catalog's newer name and build state win over what was saved.
    assert.deepStrictEqual(
      saved.libraries.map((library) => [library.name, library.status]),
      [
        ["Team docs", "ready"],
        ["Specs", "ready"],
      ],
    );

    yield* run(
      setSelection({
        threadId: "t1",
        projectId: null,
        selection: { enabled: true, categories: [], cloud: [link.id, "kb-1", "kb-not-added"] },
      }),
    );
    const note = yield* run(promptNote({ threadId: "t1", projectId: null }));
    assert.include(note, "In Acme KB: Use acme_search");
    assert.include(note, "- Specs (ID kb-1): Call chains");
    assert.include(note, `- Team docs: ${link.url}`);
    assert.notInclude(note, "kb-not-added");
    assert.notInclude(note, "knowledge_search");

    const check = yield* run(prepareCatalog({ check: link }));
    assert.include(check.prompt, link.url);

    // Without its plugin a library is hidden, and comes back with it.
    const removed = yield* run(removePlugin("acme"));
    assert.deepStrictEqual(
      removed.libraries.map((library) => library.id),
      [link.id],
    );
    yield* run(saveCloud({ libraries: removed.libraries }));
    const back = yield* run(installPlugin(pluginDir));
    assert.deepStrictEqual(back.libraries.map((library) => library.id).toSorted(), [
      link.id,
      "kb-1",
    ]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
