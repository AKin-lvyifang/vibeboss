import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";

import * as ServerConfig from "../config.ts";
import { textPdf } from "../../testkit/KnowledgePdf.ts";
import { docxFixture } from "../../testkit/docxFixture.ts";
import * as Knowledge from "./Knowledge.ts";
import { verifyDocument } from "./knowledge/Inventory.ts";
import { openKnowledgeIndex } from "./KnowledgeIndex.ts";
import { readDocument, searchPassages } from "./KnowledgeSearch.ts";

it.effect("searches files as they are in the folder and follows them when they change", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "vibeboss-knowledge-" });
    const folder = path.join(stateDir, "kb");
    const run = <A, E>(
      effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | ServerConfig.ServerConfig>,
    ) =>
      effect.pipe(
        Effect.provideService(ServerConfig.ServerConfig, {
          stateDir,
        } as unknown as ServerConfig.ServerConfig["Service"]),
      );
    yield* run(Knowledge.saveConfig({ version: 1, folder }));
    const note = path.join(folder, "续费口径.md");
    yield* fs.writeFileString(note, "# 重试规则\n自动续费失败后 3 天内重试两次。\n");
    yield* fs.writeFileString(
      path.join(folder, "演示.html"),
      "<html><body><h1>发布演示</h1><p>灰度先放 10% 用户。</p></body></html>",
    );

    const {
      results: [hit],
    } = yield* run(searchPassages("续费失败重试几次", 3, null));
    assert.strictEqual(hit?.path, "续费口径.md");
    assert.strictEqual(hit?.cite, "本地 · 续费口径.md · 重试规则");
    assert.strictEqual(
      (yield* run(searchPassages("灰度放多少用户", 3, null))).results[0]?.file,
      "演示.html",
    );

    const read = yield* run(readDocument("续费口径.md", null));
    assert.include(read.text, "## 重试规则");
    assert.strictEqual(read.truncated, false);

    yield* fs.writeFileString(
      note,
      "# 重试规则\n改为 7 天内重试三次，仍不成功再人工跟进。\n# 降级\n仍失败则降级为免费版。\n",
    );
    const updated = yield* run(searchPassages("失败后降级", 3, null));
    assert.strictEqual(updated.results[0]?.location, "降级");
    assert.strictEqual(
      (yield* run(searchPassages("3 天内重试两次", 3, null))).results.some((item) =>
        item.text.includes("两次"),
      ),
      false,
    );
    assert.isTrue(yield* fs.exists(path.join(folder, ".vibeboss", "index.sqlite")));
    const restoredTime = 1_759_276_800;
    yield* fs.writeFileString(note, "AlphaNebula");
    yield* fs.utimes(note, restoredTime, restoredTime);
    assert.include((yield* run(readDocument("续费口径.md", null))).text, "AlphaNebula");
    yield* fs.writeFileString(note, "OmegaNebula");
    yield* fs.utimes(note, restoredTime, restoredTime);
    assert.include((yield* run(readDocument("续费口径.md", null))).text, "OmegaNebula");
    assert.deepStrictEqual((yield* run(searchPassages("AlphaNebula", 3, null))).results, []);
    const tooLong = path.join(folder, "long.md");
    yield* fs.writeFileString(tooLong, "segment ".repeat(19_000) + "TruncatedNebula");
    const limited = yield* run(searchPassages("TruncatedNebula", 1, null, "long.md"));
    assert.deepStrictEqual(limited.results, []);
    assert.strictEqual(limited.truncated, 1);
    assert.isTrue((yield* run(readDocument("long.md", null))).truncated);
    yield* fs.writeFileString(tooLong, "TruncatedNebula");
    assert.strictEqual(
      (yield* run(searchPassages("TruncatedNebula", 1, null, "long.md"))).truncated,
      0,
    );
    const excluded = yield* run(readDocument("long.md", ["业务知识"])).pipe(Effect.flip);
    assert.include(excluded.message, "所选的知识库分类");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "reports pending files across a batch and directly reads the 61st file after replacement",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "vibeboss-knowledge-" });
      const folder = path.join(stateDir, "kb");
      const run = <A, E>(
        effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | ServerConfig.ServerConfig>,
      ) =>
        effect.pipe(
          Effect.provideService(ServerConfig.ServerConfig, {
            stateDir,
          } as unknown as ServerConfig.ServerConfig["Service"]),
        );
      yield* run(Knowledge.saveConfig({ version: 1, folder }));
      const names = Array.from({ length: 61 }, (_, index) => `note-${index + 10}.md`);
      const last = names.at(-1)!;
      const refresh = (text: string) =>
        Effect.forEach(
          names,
          (name) => fs.writeFileString(path.join(folder, name), name === last ? text : "unrelated"),
          { concurrency: 16, discard: true },
        );
      yield* refresh("## Archive\nOriginalNebula");
      const first = yield* run(searchPassages("OriginalNebula", 1, null));
      assert.isAbove(first.pending, 0);
      assert.deepStrictEqual(first.results, []);
      assert.include((yield* run(readDocument(last, null))).text, "OriginalNebula");

      yield* refresh("## Current\nReplacementQuasar is the current note.");
      const current = yield* run(searchPassages("ReplacementQuasar", 1, null, last));
      assert.strictEqual(current.results[0]?.location, "Current");
      assert.strictEqual(current.pending, 0);
      const old = yield* run(searchPassages("OriginalNebula", 1, null));
      assert.deepStrictEqual(old.results, []);
      assert.include((yield* run(readDocument(last, null))).text, "ReplacementQuasar");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("keeps an existing index when a subfolder cannot be read", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "vibeboss-knowledge-" });
    const folder = path.join(stateDir, "kb");
    const child = path.join(folder, "restricted");
    const run = <A, E>(
      effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | ServerConfig.ServerConfig>,
    ) =>
      effect.pipe(
        Effect.provideService(ServerConfig.ServerConfig, {
          stateDir,
        } as unknown as ServerConfig.ServerConfig["Service"]),
      );
    yield* run(Knowledge.saveConfig({ version: 1, folder }));
    yield* fs.makeDirectory(child);
    yield* fs.writeFileString(path.join(child, "private.md"), "nebulagalaxy");
    assert.lengthOf((yield* run(searchPassages("nebulagalaxy", 1, null))).results, 1);

    const restricted = FileSystem.make({
      ...fs,
      readDirectoryEntries: (dir) =>
        dir === child
          ? Effect.fail(
              PlatformError.systemError({
                _tag: "PermissionDenied",
                module: "FileSystem",
                method: "readDirectoryEntries",
              }),
            )
          : fs.readDirectoryEntries(dir),
    });
    const partial = yield* run(searchPassages("nebulagalaxy", 1, null)).pipe(
      Effect.provideService(FileSystem.FileSystem, restricted),
    );
    assert.strictEqual(partial.scanStatus, "partial");
    assert.deepStrictEqual(partial.results, []);
    const index = openKnowledgeIndex(path.join(folder, ".vibeboss", "index.sqlite"));
    try {
      assert.include(index.read("restricted/private.md")[0]?.text, "nebulagalaxy");
    } finally {
      index.close();
    }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("upgrades metadata-only PDFs, cites the physical page and drops replaced text", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "knowledge-pdf-" });
    const folder = path.join(stateDir, "kb");
    const file = "policy.PDF";
    const run = Effect.provideService(ServerConfig.ServerConfig, {
      stateDir,
    } as ServerConfig.ServerConfig["Service"]);
    yield* Knowledge.saveConfig({ version: 1, folder }).pipe(run);
    yield* fs.writeFileString(path.join(folder, file), textPdf("53D66D887387"));
    const verified = yield* verifyDocument(folder, file);
    if (verified.status !== "found") return assert.fail("fixture missing");
    const index = openKnowledgeIndex(path.join(folder, ".vibeboss", "index.sqlite"));
    try {
      index.put({ path: file, stamp: JSON.stringify([verified.file.stamp, ""]) }, "", "");
    } finally {
      index.close();
    }
    const result = yield* searchPassages("取消率", 3, null, file).pipe(run);
    assert.strictEqual(result.results[0]?.cite, "本地 · policy.PDF · 第 2 页");
    assert.strictEqual(result.metadataOnly, 0);
    assert.include((yield* readDocument(file, null).pipe(run)).text, "## 第 2 页\n取消率");
    assert.strictEqual(
      (yield* searchPassages("取消率", 3, null).pipe(run)).results[0]?.location,
      "第 2 页",
    );
    yield* fs.writeFileString(path.join(folder, file), textPdf("51654F4F65E5"));
    assert.deepStrictEqual((yield* searchPassages("取消率", 3, null, file).pipe(run)).results, []);
    assert.include((yield* readDocument(file, null).pipe(run)).text, "入住日");
    yield* fs.writeFileString(path.join(folder, file), textPdf(""));
    assert.strictEqual((yield* searchPassages("入住日", 3, null, file).pipe(run)).metadataOnly, 1);
    assert.include((yield* readDocument(file, null).pipe(run, Effect.flip)).message, "文字");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "keeps generated points and topics out of the original inventory, naming, sync and direct reads",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "knowledge-generated-" });
      const folder = path.join(stateDir, "kb");
      const run = Effect.provideService(ServerConfig.ServerConfig, {
        stateDir,
      } as ServerConfig.ServerConfig["Service"]);
      yield* run(Knowledge.saveConfig({ version: 1, folder }));
      const original = "业务知识/生成文档说明.md";
      const generated = ["业务知识/生成文档/知识点/规则.md", "业务知识/生成文档/主题/口径.md"];
      for (const file of [original, ...generated]) {
        const absolute = path.join(folder, file);
        yield* fs.makeDirectory(path.dirname(absolute), { recursive: true });
        yield* fs.writeFileString(absolute, file === original ? "existing" : "privategenerated");
      }
      const seen: string[] = [];
      const result = yield* run(
        Knowledge.organize(
          false,
          () => Effect.succeed("[]"),
          (file) =>
            Effect.sync(() => {
              seen.push(file);
              return "";
            }),
        ),
      );
      assert.deepStrictEqual(seen, [path.join(folder, original)]);
      assert.deepStrictEqual(
        result.state.docs.map((doc) => doc.path),
        [original],
      );
      assert.deepStrictEqual(
        (yield* run(searchPassages("privategenerated", 10, null))).results,
        [],
      );
      for (const file of generated) {
        yield* run(readDocument(file, null)).pipe(Effect.flip);
        yield* run(searchPassages("privategenerated", 3, null, file)).pipe(Effect.flip);
        assert.strictEqual(yield* fs.readFileString(path.join(folder, file)), "privategenerated");
      }
      assert.notInclude(yield* fs.readFileString(path.join(folder, "索引.md")), "生成文档/");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("refreshes cached Office passages previously decoded without their font", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "knowledge-symbol-" });
    const folder = path.join(stateDir, "kb");
    const file = "angles.docx";
    const run = Effect.provideService(ServerConfig.ServerConfig, {
      stateDir,
    } as ServerConfig.ServerConfig["Service"]);
    yield* Knowledge.saveConfig({ version: 1, folder }).pipe(run);
    yield* fs.writeFile(
      path.join(folder, file),
      docxFixture(
        '<w:p><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/></w:rPr><w:t>Private \uf061 position</w:t></w:r></w:p>',
      ),
    );
    const verified = yield* verifyDocument(folder, file);
    if (verified.status !== "found") return assert.fail("fixture missing");
    const index = openKnowledgeIndex(path.join(folder, ".vibeboss", "index.sqlite"));
    try {
      index.put(
        { path: file, stamp: JSON.stringify([verified.file.stamp, "", "office-symbols-1"]) },
        "",
        "Private α position",
      );
    } finally {
      index.close();
    }
    const result = yield* readDocument(file, null).pipe(run);
    assert.include(result.text, "Private \uf061 position");
    assert.notInclude(result.text, "Private α position");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
