import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as SQLite from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Config from "../../config.ts";
import { readGuide } from "../SkillMarketGuides.ts";
import { ensurePluginSchema, makeStore } from "./PluginStore.ts";
import { readTrial } from "./PluginTrial.ts";
import { makeRunner } from "./PluginRunner.ts";

const projectId = ProjectId.make("local");
const client = { key: "one", native: false, readFiles: true };
const sample = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem,
    path = yield* Path.Path;
  const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
  const example = readGuide("vibeboss-create-plugin")!;
  const code = (kind: string) =>
    [...example.matchAll(new RegExp("```" + kind + "\\n([\\s\\S]*?)\\n```", "gu"))].map(
      (match) => match[1]!,
    );
  const json = code("json");
  const manifest = { ...JSON.parse(json[0]!), ...JSON.parse(json[1]!) };
  const dir = path.join(root, "note");
  yield* fs.makeDirectory(dir);
  const put = (name: string, body: string) => fs.writeFileString(path.join(dir, name), body);
  yield* put("plugin.json", JSON.stringify(manifest));
  yield* put("SKILL.md", code("md")[0]!);
  yield* put("tools.js", code("js")[1]!);
  yield* put("panel.html", code("html")[1]!);
  yield* ensurePluginSchema;
  const store = yield* makeStore;
  const install = Effect.gen(function* () {
    const { plugin, files } = yield* readTrial(projectId, root, "note");
    yield* store.tryLocal(plugin, files, false);
    return plugin;
  });
  return { store, install, put, root };
});
const layer = Layer.mergeAll(
  NodeServices.layer,
  FetchHttpClient.layer,
  SQLite.layer({ filename: ":memory:" }),
  Config.layerTest(".", { prefix: "vb-plugin-test-" }).pipe(Layer.provide(NodeServices.layer)),
);

it.effect("retains trial data across edits and rejects pending writes to an obsolete version", () =>
  Effect.gen(function* () {
    const { store, install, put, root } = yield* sample;
    assert.equal((yield* Effect.flip(readTrial(projectId, root, "../note"))).field, "dir");
    const plugin = yield* install;
    const first = yield* store.installed(plugin.id);
    const saved = [{ projectId, key: "note", value: "saved" }];
    yield* store.commit(first, saved);
    const edit = yield* store.installed(plugin.id);
    yield* put("panel.html", "<main>Updated</main>");
    const next = yield* install;
    assert.equal(next.id, plugin.id);
    assert.notEqual(next.id, "sample.note");
    assert.notEqual(next.digest, plugin.digest);
    assert.equal(
      (yield* Effect.flip(store.commit(edit, [{ projectId, key: "note", value: "late" }]))).reason,
      "changed",
    );
    const { at } = yield* store.remove(next);
    assert.equal((yield* Effect.flip(store.installed(next.id))).reason, "not_found");
    yield* store.undoRemove(client, { id: next.id, at });
    assert.deepEqual(yield* store.readStorage(next.id, projectId), saved);
    assert.deepEqual(yield* store.readStorage("sample.note", projectId), []);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live(
  "stops a runaway script, separates load and tool failures, and leaves the next call usable",
  () =>
    Effect.gen(function* () {
      const runner = yield* makeRunner;
      const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      const stop = yield* Effect.abortSignal;
      const run = (code: string) =>
        runner(
          {
            runtime: "quickjs",
            code,
            tool: "load",
            input: {},
            surface: "panel",
            projects: [],
            storage: [],
            uses: [],
            callId: "invocation",
          },
          stop,
          root,
        );
      for (const [code, reason] of [
        ["function run(){", "load_failed"],
        ["function run(){throw new Error('bad input')}", "plugin_error"],
        ["function run(){for(;;){}}", "timeout"],
        ["function run(){new ArrayBuffer(40*1024*1024)}", "resource_limit"],
        ["function run(name,input,api){api.fetch('https://example.org')}", "denied"],
      ] as const)
        assert.equal((yield* Effect.flip(run(code))).reason, reason);
      assert.equal((yield* run("function run(){return {text:'ok'}}")).output.text, "ok");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("keeps trials and delisted plugins manageable with only a cached catalog", () =>
  Effect.gen(function* () {
    const { store, install } = yield* sample;
    const trial = yield* install;
    const sql = yield* SqlClient.SqlClient;
    const plugin = { ...trial, id: "sample.note", label: "community" as const };
    const metadata = JSON.stringify({ plugin, enabled: true, revision: 1 });
    yield* sql`INSERT INTO vibeboss_plugins(id, metadata) VALUES(${plugin.id}, ${metadata})`;
    const installed = Effect.gen(function* () {
      return Option.getOrThrow(yield* Stream.runHead(store.subscribe)).installed;
    });
    assert.isUndefined((yield* installed).find((x) => x.plugin.id === plugin.id)?.delisted);
    yield* sql`INSERT INTO vibeboss_plugin_catalog(id,body) VALUES(1,'{"plugins":[]}')`;
    const entries = yield* installed;
    assert.equal(entries.length, 2);
    assert.isUndefined(entries.find((x) => x.plugin.id === trial.id)?.delisted);
    assert.isTrue(entries.find((x) => x.plugin.id === plugin.id)?.delisted);
    yield* store.setEnabled(client, { id: plugin.id, digest: plugin.digest, enabled: false });
    const { at } = yield* store.remove(plugin);
    assert.deepEqual(
      (yield* installed).map((x) => x.plugin.id),
      [trial.id],
    );
    yield* store.undoRemove(client, { id: plugin.id, at });
    const restored = (yield* installed).find((x) => x.plugin.id === plugin.id);
    assert.isTrue(restored?.delisted);
    assert.isFalse(restored?.enabled);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live("enabling a broken plugin fails without turning it on or invoking a tool", () =>
  Effect.gen(function* () {
    const { store, install, put } = yield* sample;
    yield* put("tools.js", "throw new Error('private detail'); function run() {}");
    const broken = yield* install;
    const toggle = (plugin: typeof broken, enabled: boolean) =>
      store.setEnabled(client, { id: plugin.id, digest: plugin.digest, enabled });
    yield* toggle(broken, false);
    assert.equal((yield* Effect.flip(toggle(broken, true))).reason, "load_failed");
    assert.isFalse((yield* store.installed(broken.id)).enabled);
    yield* put("tools.js", "function run(){throw new Error('only on a tool call')}");
    const fixed = yield* install;
    yield* toggle(fixed, false);
    yield* toggle(fixed, true);
    assert.isTrue((yield* store.installed(fixed.id)).enabled);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);
