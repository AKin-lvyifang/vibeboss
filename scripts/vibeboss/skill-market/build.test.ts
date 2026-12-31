import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  MARKET_MAX_ZIP_BYTES,
  MarketIndex,
  MarketPublication,
} from "@t3tools/contracts/vibebossMarket";
import { SYNC_SKILL_MAX_BYTES } from "@t3tools/contracts/vibebossSync";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import JSZip from "jszip";

import { buildMarket, changes, zipFiles } from "./build.ts";

const encodeCatalog = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const isPublication = Schema.is(MarketPublication);
const decodeIndex = Schema.decodeUnknownEffect(MarketIndex);

const main = Buffer.from("---\nname: example\n---\n正文\n");
const text = { zh: "示例", en: "Example" };
const catalog = {
  groups: [{ id: "docs", name: text, skills: ["author.example"] }],
  featured: ["author.example"],
  skills: [
    {
      id: "author.example",
      folder: "example",
      via: "zip",
      label: "official",
      name: text,
      summary: text,
      detail: text,
      tags: [text],
      examples: [text],
      needs: [],
      author: "Example",
      license: "MIT",
    },
  ],
};

it.layer(NodeCrypto.layer)("market archives", (it) => {
  it.effect("preserves binary content and UTF-8 paths independently of iteration order", () =>
    Effect.gen(function* () {
      const name = "素材/例子.png";
      const image = Buffer.from([0, 255, 12, 10, 13]);
      const files = new Map([
        ["SKILL.md", main],
        [name, image],
      ]);
      const a = yield* zipFiles("example", files);
      const b = yield* zipFiles("example", new Map([...files].reverse()));
      assert.deepEqual(a.bytes, b.bytes);
      const zip = yield* Effect.promise(() => JSZip.loadAsync(a.bytes));
      assert.deepEqual(Object.keys(zip.files), ["SKILL.md", name]);
      assert.deepEqual(yield* Effect.promise(() => zip.file(name)!.async("nodebuffer")), image);
    }),
  );

  it.effect.each([
    { path: "CON.txt", issue: "unsupported" },
    { path: "user/private.md", issue: "private writing data" },
    { path: "skill.md", issue: "case collision" },
    { path: "references/.env.local", issue: "sync exclusion" },
    { path: "cache.tmp", issue: "sync exclusion" },
    { path: "notes/ignored.md", issue: "excluded by .gitignore" },
  ])("refuses to publish $path", ({ path, issue }) =>
    Effect.gen(function* () {
      const files = new Map([
        ["SKILL.md", Buffer.from("---\nname: human-doc-writing\n---\n")],
        [".gitignore", Buffer.from("notes/\n")],
        [path, Buffer.from("content")],
      ]);
      const error = yield* Effect.flip(zipFiles("human-doc-writing", files));
      assert.include(error.message, issue);
      assert.include(error.message, path);
    }),
  );

  it.effect("includes the installed marker in the sync limit and also caps transfer size", () =>
    Effect.gen(function* () {
      const files = new Map<string, Uint8Array>([
        ["SKILL.md", main],
        ["document", new Uint8Array(SYNC_SKILL_MAX_BYTES - main.length)],
      ]);
      const unpacked = yield* Effect.flip(zipFiles("example", files));
      assert.include(unpacked.message, "marker");
      const random = yield* SecureRandom.SecureRandom;
      files.set("document", yield* random.randomBytes(MARKET_MAX_ZIP_BYTES + 1));
      const zipped = yield* Effect.flip(zipFiles("example", files));
      assert.include(zipped.message, "ZIP exceeds");
    }),
  );
});

it.live(
  "only builds committed files, rejects links and keeps newer listings from hiding readable skills",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "market-build-" });
      const repo = path.join(root, "repo");
      const folder = path.join(repo, "skills", "example");
      const output = path.join(root, "result");
      yield* fs.makeDirectory(folder, { recursive: true });
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const git = Effect.fn("Test.marketGit")(function* (...args: string[]) {
        const code = yield* spawner.exitCode(
          ChildProcess.make(
            "git",
            ["-c", "user.name=Example", "-c", "user.email=example@example.invalid", ...args],
            { cwd: repo, env: { HOME: root } },
          ),
        );
        assert.strictEqual(Number(code), 0);
      });
      yield* fs.writeFileString(path.join(repo, "catalog.json"), yield* encodeCatalog(catalog));
      yield* fs.writeFileString(path.join(repo, ".gitignore"), "*.private\n");
      yield* fs.writeFile(path.join(folder, "SKILL.md"), main);
      yield* git("init", "-q");
      yield* git("add", ".");
      yield* git("commit", "-qm", "example");
      const build = buildMarket({ repo, output });
      const hidden = path.join(folder, "writing.private");
      yield* fs.writeFileString(hidden, "ignored");
      assert.include(String(yield* Effect.flip(build)), "writing.private");
      yield* fs.remove(hidden);
      yield* fs.writeFileString(path.join(folder, "notes.md"), "untracked");
      assert.include(String(yield* Effect.flip(build)), "notes.md");
      yield* git("add", ".");
      assert.include(String(yield* Effect.flip(build)), "uncommitted");
      yield* fs.symlink("SKILL.md", path.join(folder, "link"));
      yield* git("add", ".");
      yield* git("commit", "-qm", "link");
      assert.include(String(yield* Effect.flip(build)), "link or unsupported file");
      assert.isFalse(yield* fs.exists(path.join(output, "index.json")));
      yield* git("rm", "-q", "skills/example/link");
      yield* git("commit", "-qm", "remove link");
      const { index } = yield* build;
      const mixed = { ...index, skills: [{ via: "future" }, ...index.skills] };
      assert.isFalse(isPublication(mixed));
      const restored = yield* decodeIndex(mixed);
      assert.deepEqual(
        restored.skills.map((s) => s.id),
        ["author.example"],
      );
      const skill = restored.skills[0]!;
      const previous = {
        ...index,
        skills: [
          { ...skill, author: "Older" },
          { ...skill, id: "gone" },
        ],
      };
      assert.deepEqual(changes(index, previous), {
        added: [],
        updated: ["author.example"],
        removed: ["gone"],
        unchanged: [],
      });
    }).pipe(Effect.provide([NodeServices.layer, NodeCrypto.layer]), Effect.scoped),
);

it.live("pins the original skill license, falling back only to the same commit's root", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "market-license-" });
    const repo = path.join(root, "catalog");
    const upstream = path.join(root, "source");
    const output = path.join(root, "out");
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const git = (cwd: string, ...args: string[]) =>
      spawner.string(
        ChildProcess.make(
          "git",
          ["-c", "user.name=Example", "-c", "user.email=example@example.invalid", ...args],
          { cwd, env: { HOME: root } },
        ),
      );
    const commit = Effect.fn("Test.marketRevision")(function* (cwd: string) {
      yield* git(cwd, "add", ".");
      yield* git(cwd, "commit", "-qm", "fixture");
      return (yield* git(cwd, "rev-parse", "HEAD")).trim();
    });
    yield* fs.makeDirectory(path.join(upstream, "example"), { recursive: true });
    yield* git(upstream, "init", "-q");
    yield* fs.writeFile(path.join(upstream, "example/SKILL.md"), main);
    const missing = yield* commit(upstream);
    yield* fs.writeFileString(path.join(upstream, "License.md"), "root\r\n");
    const inherited = yield* commit(upstream);
    yield* fs.writeFileString(path.join(upstream, "example/LICENSE.txt"), "skill\n");
    const own = yield* commit(upstream);
    yield* git(upstream, "clone", "-q", "--bare", ".", path.join(root, "demo/source.git"));
    yield* fs.makeDirectory(repo);
    yield* git(repo, "init", "-q");
    const pack = Effect.fn("Test.packRevision")(function* (revision: string) {
      const from = {
        repo: "demo/source",
        path: "example",
        commit: revision,
        reviewedAt: "2026-12-31",
      };
      const skills = [{ ...catalog.skills[0], label: "verified", from }];
      yield* fs.writeFileString(
        path.join(repo, "catalog.json"),
        yield* encodeCatalog({ ...catalog, skills }),
      );
      yield* commit(repo);
      const { index } = yield* buildMarket({ repo, output, cache: root });
      const entry = index.skills[0]!;
      assert(entry.via === "zip");
      const bytes = yield* fs.readFile(
        path.join(output, "packages/example", entry.package.sha256 + ".zip"),
      );
      const zip = yield* Effect.promise(() => JSZip.loadAsync(bytes));
      const licenses = zip.file(/^license(?:\.txt|\.md)?$/iu);
      assert.lengthOf(licenses, 1);
      const file = licenses[0]!;
      return [file.name, yield* Effect.promise(() => file.async("string"))];
    });
    assert.include(String(yield* Effect.flip(pack(missing))), "missing license file");
    assert.deepEqual(yield* pack(inherited), ["LICENSE", "root\r\n"]);
    assert.deepEqual(yield* pack(own), ["LICENSE.txt", "skill\n"]);
  }).pipe(Effect.provide([NodeServices.layer, NodeCrypto.layer]), Effect.scoped),
);
