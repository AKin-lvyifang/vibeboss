import type { VibeBossTodayTodo } from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as ServerConfig from "../../config.ts";
import * as Today from "./Today.ts";

const oldTodo: VibeBossTodayTodo = {
  id: "old",
  title: "原待办",
  project: "项目",
  tier: "mid",
  due: null,
  people: [],
  done: false,
  createdAt: "2026-11-30",
  source: "lark",
  why: "",
  background: "",
  asks: [],
  waiting: "",
  chat: "",
  messages: [],
};

it.effect("reads old store data and retains progress counts across concurrent writes", () =>
  Effect.gen(function* () {
    const paths = yield* Today.files;
    const empty = yield* Today.readStore();
    const lastRun = { at: "2026-12-01", added: 2, messages: 3, gaps: [], error: null };
    yield* Today.writeText(paths.store, JSON.stringify({ ...empty, todos: [oldTodo], lastRun }));
    assert.deepStrictEqual((yield* Today.readStore()).lastRun, lastRun);
    yield* Effect.all(
      [
        Today.modifyStore((store) => ({ ...store, lastRun: { ...lastRun, updated: 1 } })),
        Today.modifyStore((store) => ({ ...store, projects: ["新项目"] })),
      ],
      { concurrency: "unbounded" },
    );
    const saved = yield* Today.readStore();
    assert.deepStrictEqual(saved.todos, [oldTodo]);
    assert.strictEqual(saved.lastRun?.updated, 1);
    assert.deepStrictEqual(saved.projects, ["新项目"]);
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        ServerConfig.layerTest(".", { prefix: "vb-today-test-" }).pipe(
          Layer.provide(NodeServices.layer),
        ),
      ),
    ),
  ),
);

it.effect(
  "keeps the previous complete store and archive visible to readers holding the old file",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const paths = yield* Today.files;
      yield* Today.touch();
      yield* Today.writeText(paths.archive, "[]");
      for (const file of [paths.store, paths.archive]) yield* fs.link(file, file + ".reader");
      const previous = yield* fs.readFileString(paths.store);
      yield* Today.modifyStore((store) => ({
        ...store,
        projects: ["new"],
        todos: [{ ...oldTodo, done: true, doneAt: "2000-01-01" }],
      }));
      assert.strictEqual(yield* fs.readFileString(paths.store + ".reader"), previous);
      assert.strictEqual(yield* fs.readFileString(paths.archive + ".reader"), "[]");
      assert.deepStrictEqual((yield* Today.readStore()).projects, ["new"]);
      assert.include(yield* fs.readFileString(paths.archive), oldTodo.title);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          ServerConfig.layerTest(".", { prefix: "vb-today-atomic-" }).pipe(
            Layer.provide(NodeServices.layer),
          ),
        ),
      ),
    ),
);
