import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ServerConfig from "../config.ts";
import * as Files from "./SkillMarketFiles.ts";
import * as Lark from "./SkillMarketLark.ts";

const runtime = ServerConfig.layerTest(import.meta.dirname, { prefix: "market-files-" }).pipe(
  Layer.provideMerge(NodeServices.layer),
  Layer.provideMerge(NodeCrypto.layer),
);
const fixture = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const client = yield* Files.make.pipe(
    Effect.provideService(ServerConfig.ServerConfig, {
      ...config,
      devUrl: new URL("http://127.0.0.1"),
    }),
  );
  const folder = "writing";
  const dir = path.join(config.stateDir, "vibeboss", "preview", "codex", "skills", folder);
  const local = (relative: string) => path.join(dir, relative);
  const plan = (version: string, contents: Record<string, string>) =>
    client.plan(
      "codex",
      folder,
      {
        folder,
        sha256: version.repeat(64),
        files: new Map(
          Object.entries({ "SKILL.md": version, ...contents }).map(([name, value]) => [
            name,
            Buffer.from(value),
          ]),
        ),
      },
      "2026-12-30T12:00:00.000Z",
    );
  return { client, folder, dir, local, fs, path, plan };
});
it.effect("saves conflicts, retains user edits and restores user files after a reinstall", () =>
  Effect.gen(function* () {
    const { client, folder, dir, local, fs, path, plan } = yield* fixture;
    const first = yield* plan("a", {
      conflict: "original",
      edited: "initial",
      obsolete: "remove",
      removed: "old",
    });
    yield* first!.apply;
    for (const file of ["edited", "removed", "conflict", "mine"])
      yield* fs.writeFileString(local(file), "mine");
    const next = yield* plan("b", { conflict: "published", edited: "initial", extra: "added" });
    assert.strictEqual(next?.saved.length, 1);
    assert.strictEqual(yield* fs.readFileString(local("conflict")), "mine");
    yield* next!.apply;
    assert.strictEqual(yield* fs.readFileString(local("conflict")), "published");
    assert.strictEqual(yield* fs.readFileString(path.join(next!.backupPath, "conflict")), "mine");
    assert.isFalse(yield* fs.exists(local("obsolete")));
    for (const file of ["edited", "removed", "mine"])
      assert.strictEqual(yield* fs.readFileString(local(file)), "mine");
    const at = "2026-12-30T12:01:00.000Z";
    assert.isTrue(yield* client.remove("codex", folder, { folder }, at));
    assert.isFalse(yield* fs.exists(dir));
    const reinstall = yield* plan("c", {});
    yield* reinstall!.apply;
    assert.strictEqual(yield* fs.readFileString(local("mine")), "mine");
    assert.strictEqual(yield* fs.readFileString(local("SKILL.md")), "c");
    assert.isFalse(yield* client.undo("codex", folder, { folder }, at));
  }).pipe(Effect.provide(runtime)),
);
it.effect("rejects a linked parent before applying any part of the update", () =>
  Effect.gen(function* () {
    const { local, fs, plan } = yield* fixture;
    const first = yield* plan("a", { text: "old" });
    yield* first!.apply;
    const target = yield* fs.makeTempDirectoryScoped();
    yield* fs.symlink(target, local("ref"));
    const exit = yield* Effect.exit(plan("b", { text: "new", "ref/data": "extra" }));
    assert.strictEqual(exit._tag, "Failure");
    assert.strictEqual(yield* fs.readFileString(local("text")), "old");
    assert.deepEqual(yield* fs.readDirectory(target), []);
  }).pipe(Effect.provide(runtime)),
);

it("uses the current meeting skill when both names exist and the legacy pair otherwise", () => {
  const name = { zh: "会议", en: "Meetings" };
  const pack = {
    members: [
      { id: "lark-shared", name },
      { id: "lark-meeting", name },
      { id: "unavailable", name },
    ],
    renamed: { "lark-meeting": ["lark-vc", "lark-minutes"] },
  } as const;
  const all = ["lark-shared", "lark-vc", "lark-minutes", "lark-meeting"];
  const available = new Map(all.map((id) => [id, { name: id, version: "1" }]));
  assert.deepEqual(
    Lark.members(pack, available).map((m) => m.folder),
    ["lark-shared", "lark-meeting"],
  );
  available.delete("lark-meeting");
  assert.deepEqual(
    Lark.members(pack, available).map((m) => m.folder),
    ["lark-shared", "lark-vc", "lark-minutes"],
  );
});

it.effect("recovers only journaled regular files from an interrupted market write", () =>
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const market = path.join(config.stateDir, "vibeboss", "market");
    const pending = path.join(market, "pending");
    const batch = "dc68e932-042a-4793-9aa9-023a32b4d931";
    const dir = path.join(config.stateDir, "vibeboss", "preview", "codex", "skills", "writing");
    const temp = path.join(dir, batch + ".tmp");
    const extra = path.join(
      config.stateDir,
      "vibeboss",
      "preview",
      "hermes",
      "skills",
      "writing",
      batch + ".tmp",
    );
    const other = path.join(dir, "62d9b2d0-8805-48b1-a85b-06eb6bf86c46.tmp");
    const own = path.join(dir, "user.tmp");
    const outside = path.join(market, batch + ".tmp");
    const folder = path.join(dir, "folder", batch + ".tmp");
    yield* fs.makeDirectory(pending, { recursive: true });
    yield* fs.makeDirectory(folder, { recursive: true });
    yield* fs.makeDirectory(path.dirname(extra), { recursive: true });
    for (const file of [temp, extra, other, own, outside]) yield* fs.writeFileString(file, "data");
    const log = path.join(pending, batch);
    yield* fs.writeFileString(log, JSON.stringify([temp, extra, own, outside, folder]));
    const { plan } = yield* fixture;
    const change = yield* plan("b", { "notes.md": "test" });
    if (!change) return assert.fail("expected a fresh installation");
    yield* change.apply;
    assert.isFalse(yield* fs.exists(temp));
    assert.isFalse(yield* fs.exists(extra));
    assert.isFalse(yield* fs.exists(log));
    assert.strictEqual((yield* fs.stat(folder)).type, "Directory");
    for (const file of [other, own, outside])
      assert.strictEqual(yield* fs.readFileString(file), "data");
  }).pipe(Effect.scoped, Effect.provide(runtime)),
);
