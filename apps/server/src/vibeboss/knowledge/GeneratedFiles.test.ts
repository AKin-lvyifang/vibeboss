import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import { ensureVibeBossSchema } from "../VibeBossSchema.ts";
import { digest, parseGenerated, renderGenerated } from "./GeneratedFormat.ts";
import { canReplace, identifyLibrary, rebuild } from "./GeneratedIndex.ts";

const point = {
  kind: "point",
  title: "取消率",
  type: "口径",
  scope: "酒店订单",
  aliases: ["取消占比", "Cancel Rate", "Ｃancel rate"],
  revision: 1,
  sources: [
    { kind: "document", path: "业务知识/口径.pdf", revision: "v1", page: 3, quote: "不含测试单" },
    { kind: "conversation", threadId: "first", messageId: "message", quote: "仅看已支付订单" },
  ],
} as const;
const topic = (id: string) =>
  renderGenerated(
    {
      kind: "topic",
      title: "订单口径",
      aliases: [],
      type: "主题",
      scope: "酒店订单",
      revision: 1,
      sources: [{ kind: "point", id, revision: 1 }],
    },
    `口径说明\n\n约束 → [[${id}]]\n约束 → [[${id}]]\n\n\`\`\`\n取代 → [[${id}]]\n\`\`\``,
  );
const pointPath = "业务知识/生成文档/知识点/取消率.md";
const topicPath = "业务知识/生成文档/主题/口径.md";

it("keeps the fixed id across revisions and parses only typed links in the Markdown body", () => {
  const first = renderGenerated(point, "不含测试单");
  const second = renderGenerated({ ...point, id: first.id, revision: 2 }, "不含测试单和内部订单");
  assert.match(first.id, /^K-/);
  assert.strictEqual(second.id, first.id);
  assert.deepStrictEqual(
    parseGenerated(second.text.replaceAll("\n", "\r\n"))?.header.sources,
    point.sources,
  );
  const overview = topic(first.id);
  assert.match(overview.id, /^T-/);
  assert.deepStrictEqual(parseGenerated(overview.text)?.links, [
    { relation: "约束", targetId: first.id },
  ]);
  for (const broken of [
    first.text.replace(first.id, overview.id),
    first.text.replace("type: 口径", "type: 决定"),
    first.text.replace("type: 口径", "type: 主题"),
    first.text.replace("page: 3", "page: 0"),
    first.text.replace("revision: 1", "revision: 1\nrevision: 2"),
    first.text.replace("业务知识/", "../"),
    first.text.replace("业务知识/", "D:/"),
    first.text.replace("业务知识/", "业务知识/生成文档/主题/"),
    first.text.replace("kind: point", "kind: ["),
    first.text.replace("knowledge/v1", "knowledge/v2"),
  ])
    assert.isNull(parseGenerated(broken));
});

const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const sql = yield* SqlClient.SqlClient;
  const library = yield* fs.realPath(
    yield* fs.makeTempDirectoryScoped({ prefix: "knowledge-index-" }),
  );
  const { key } = yield* identifyLibrary(library);
  const file = (relative: string) => path.join(library, ...relative.split("/"));
  for (const name of [pointPath, topicPath])
    yield* fs.makeDirectory(path.dirname(file(name)), { recursive: true });
  const first = renderGenerated(point, "不含测试单");
  const overview = topic(first.id);
  const expected = { path: pointPath, digest: digest(first.text) };
  yield* ensureVibeBossSchema();
  yield* fs.writeFileString(file(pointPath), first.text);
  yield* fs.writeFileString(file(topicPath), overview.text);
  const journal = (update: string, status: string, after: string | null) =>
    Effect.gen(function* () {
      yield* sql`INSERT INTO vibeboss_kb_updates(library,id,created_at,status) VALUES (${key},${update},'now',${status})`;
      yield* sql`INSERT INTO vibeboss_kb_changes(library,update_id,entry_id,path,before_text,after_text,after_digest)
      VALUES (${key},${update},${first.id},${pointPath},${first.text},${after},${after === null ? null : digest(after)})`;
    });
  return { fs, path, sql, library, key, file, first, overview, expected, journal };
});
const run = Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }));

it.effect(
  "rebuilds aliases and backlinks from files, preserving edits, history and library boundaries",
  () =>
    Effect.gen(function* () {
      const { fs, path, sql, library, key, file, first, overview, expected, journal } =
        yield* fixture;
      yield* journal("one", "committed", first.text);
      assert.strictEqual((yield* rebuild(library)).indexed, 2);
      assert.isTrue(yield* canReplace(library, first.id, expected));
      assert.isFalse(
        yield* canReplace(library, overview.id, { path: topicPath, digest: digest(overview.text) }),
      );
      assert.deepStrictEqual(
        yield* sql`SELECT alias FROM vibeboss_kb_aliases WHERE entry_id=${first.id} ORDER BY alias`,
        [{ alias: "cancel rate" }, { alias: "取消占比" }, { alias: "取消率" }],
      );
      assert.deepStrictEqual(
        yield* sql`SELECT entry_id,relation FROM vibeboss_kb_links WHERE target_id=${first.id}`,
        [{ entry_id: overview.id, relation: "约束" }],
      );
      const other = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      yield* fs.makeDirectory(path.dirname(path.join(other, pointPath)), { recursive: true });
      yield* fs.writeFileString(path.join(other, pointPath), first.text);
      const otherIndex = yield* rebuild(other);
      assert.isFalse(yield* canReplace(other, first.id, expected));
      assert.isTrue(yield* canReplace(library, first.id, expected));
      const edit = first.text.replace("取消占比", "撤单占比");
      yield* fs.writeFileString(file(pointPath), edit);
      assert.isFalse(yield* canReplace(library, first.id, expected));
      yield* sql`DELETE FROM vibeboss_kb_files WHERE library=${key}`;
      yield* sql`DELETE FROM vibeboss_kb_aliases WHERE library=${key}`;
      yield* sql`DELETE FROM vibeboss_kb_links WHERE library=${key}`;
      yield* rebuild(library);
      assert.isFalse(yield* canReplace(library, first.id, { ...expected, digest: digest(edit) }));
      assert.deepStrictEqual(
        yield* sql`SELECT library FROM vibeboss_kb_aliases WHERE alias='取消占比'`,
        [{ library: otherIndex.library }],
      );
      assert.deepStrictEqual(
        yield* sql`SELECT library FROM vibeboss_kb_aliases WHERE alias='撤单占比'`,
        [{ library: key }],
      );
      assert.deepStrictEqual(yield* sql`SELECT after_text FROM vibeboss_kb_changes`, [
        { after_text: first.text },
      ]);
      assert.strictEqual(yield* fs.readFileString(file(pointPath)), edit);
      yield* journal("edited", "committed", edit);
      yield* sql`UPDATE vibeboss_kb_changes SET manual=1 WHERE update_id='edited'`;
      yield* rebuild(library);
      assert.isFalse(yield* canReplace(library, first.id, { ...expected, digest: digest(edit) }));
      yield* fs.writeFileString(file(pointPath), first.text + "手改正文");
      yield* rebuild(library);
      assert.deepStrictEqual(
        yield* sql`SELECT protected FROM vibeboss_kb_files WHERE library=${key} AND entry_id=${first.id}`,
        [{ protected: 1 }],
      );
    }).pipe(Effect.scoped, run, Effect.provide(NodeServices.layer)),
);

it.effect("does not publish conflicting, malformed, unfinished or withdrawn files", () =>
  Effect.gen(function* () {
    const { fs, sql, library, file, first, expected, journal } = yield* fixture;
    const duplicate = pointPath.replace("取消率", "新名称");
    yield* journal("one", "committed", first.text);
    yield* rebuild(library);
    assert.isTrue(yield* canReplace(library, first.id, expected));
    yield* fs.writeFileString(file(duplicate), first.text);
    assert.isFalse(yield* canReplace(library, first.id, expected));
    yield* fs.writeFileString(file(topicPath), "---\ninvalid");
    assert.strictEqual((yield* rebuild(library)).indexed, 0);
    assert.isFalse(yield* canReplace(library, first.id, expected));
    yield* fs.remove(file(pointPath));
    assert.strictEqual((yield* rebuild(library)).indexed, 1);
    assert.isTrue(yield* canReplace(library, first.id, { ...expected, path: duplicate }));
    yield* journal("two", "pending", null);
    assert.strictEqual((yield* rebuild(library)).indexed, 0);
    yield* sql`UPDATE vibeboss_kb_updates SET status='aborted' WHERE id='two'`;
    assert.strictEqual((yield* rebuild(library)).indexed, 1);
    yield* journal("three", "committed", null);
    assert.strictEqual((yield* rebuild(library)).indexed, 0);
    assert.strictEqual(yield* fs.readFileString(file(duplicate)), first.text);
  }).pipe(Effect.scoped, run, Effect.provide(NodeServices.layer)),
);

it.effect.skipIf(!symlinksSupported)(
  "rejects a matching copy outside the library even if a link replaces the original after a scan",
  () =>
    Effect.gen(function* () {
      const { fs, path, file, first, journal, library, expected } = yield* fixture;
      yield* journal("one", "committed", first.text);
      yield* rebuild(library);
      const copy = path.join(yield* fs.makeTempDirectoryScoped(), "external.md");
      yield* fs.writeFileString(copy, first.text);
      yield* fs.remove(file(pointPath));
      yield* fs.symlink(copy, file(pointPath));
      assert.isFalse(yield* canReplace(library, first.id, expected));
      assert.strictEqual((yield* rebuild(library)).indexed, 1);
      assert.strictEqual(yield* fs.readFileString(copy), first.text);
    }).pipe(Effect.scoped, run, Effect.provide(NodeServices.layer)),
);

it.effect("keeps the previous complete index if updating a relation fails", () =>
  Effect.gen(function* () {
    const { fs, file, first, sql, library } = yield* fixture;
    yield* rebuild(library);
    yield* fs.writeFileString(file(pointPath), first.text.replace("取消率", "新口径"));
    yield* sql`CREATE TRIGGER stop_rebuild BEFORE INSERT ON vibeboss_kb_links
      BEGIN SELECT RAISE(ABORT, 'interrupted'); END`;
    assert.isTrue(yield* Effect.isFailure(rebuild(library)));
    assert.deepStrictEqual(
      yield* sql`SELECT title FROM vibeboss_kb_files WHERE entry_id=${first.id}`,
      [{ title: point.title }],
    );
    assert.deepStrictEqual(yield* sql`SELECT alias FROM vibeboss_kb_aliases WHERE alias='取消率'`, [
      { alias: point.title },
    ]);
  }).pipe(Effect.scoped, run, Effect.provide(NodeServices.layer)),
);

it.effect("does not grant automatic write access to another library at a reused path", () =>
  Effect.gen(function* () {
    const { fs, path, file, library, first, journal, expected } = yield* fixture;
    yield* journal("one", "committed", first.text);
    yield* rebuild(library);
    assert.isTrue(yield* canReplace(library, first.id, expected));
    const backup = path.join(yield* fs.makeTempDirectoryScoped(), "old");
    yield* fs.rename(library, backup);
    yield* fs.makeDirectory(path.dirname(file(pointPath)), { recursive: true });
    yield* fs.writeFileString(file(pointPath), first.text);
    assert.isFalse(yield* canReplace(library, first.id, expected));
    yield* rebuild(library);
    assert.isFalse(yield* canReplace(library, first.id, expected));
  }).pipe(Effect.scoped, run, Effect.provide(NodeServices.layer)),
);
