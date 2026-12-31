import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FileSystem from "effect/FileSystem";
import { ServerConfig } from "../../config.ts";
import * as Memory from "../ProjectMemory.ts";
import { ensureVibeBossSchema } from "../VibeBossSchema.ts";
import * as Store from "./TaskCardStore.ts";
import * as Files from "./TaskCardFiles.ts";
import { isCardTask } from "../ProjectMemoryText.ts";
const db = NodeSqliteClient.layer({ filename: ":memory:" });
it.effect(
  "uses the card header, skips marked files and retains both versions if a user edits before recovery",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped();
      const stateDir = yield* fs.makeTempDirectoryScoped();
      yield* Effect.gen(function* () {
        yield* ensureVibeBossSchema();
        const store = yield* Store.make;
        const threadId = ThreadId.make("t");
        const files = yield* Files.make(store, EnvironmentId.make("local"));
        const c = yield* store.create({
          id: "a",
          title: "Build",
          description: "Ship",
          projectId: ProjectId.make("p"),
          projectTitle: "Test",
          leadThreadId: threadId,
          stage: "active",
          origin: "lead",
          size: "medium",
          kind: "feature",
        });
        const path = "tasks/build.md";
        const first = yield* files.stage(c, root, { path, content: "Original" });
        expect((yield* store.recover()).deliveries[0]?.target).toBe("file");
        yield* files.deliver(first);
        const prior = yield* Memory.readFile(root, path);
        expect(prior.content).toContain("进行中");
        expect(prior.content).toContain("local");
        expect(isCardTask(prior.content)).toBe(true);
        const second = yield* files.stage(yield* store.get("a"), root, {
          path,
          content: "New text",
          expectedVersion: prior.version,
        });
        yield* Memory.writeFile(
          root,
          { path, content: "Manual", expectedVersion: prior.version },
          { author: "user", source: "test" },
        );
        const conflict = yield* Effect.flip(files.deliver(second));
        expect(conflict.code).toBe("conflict");
        expect((yield* Memory.readFile(root, path)).content).toBe("Manual");
        expect((yield* Memory.readFile(root, "tasks/build-任务卡-1.md")).content).toContain(
          "New text",
        );
        expect((yield* store.recover()).deliveries).toHaveLength(0);
        const secondCard = yield* store.create({
          id: "second",
          title: "Archive",
          description: "Ship",
          projectId: ProjectId.make("p"),
          projectTitle: "Test",
          leadThreadId: threadId,
          stage: "active",
          origin: "lead",
          size: "medium",
          kind: "feature",
        });
        const other = "tasks/archive-me.md";
        yield* files.deliver(
          yield* files.stage(secondCard, root, { path: other, content: "Original" }),
        );
        const active = yield* Memory.readFile(root, other);
        const edited = active.content.replace("Original", "Manual edit");
        yield* Memory.writeFile(
          root,
          { path: other, content: edited, expectedVersion: active.version },
          { author: "user", source: "test" },
        );
        yield* store.change({ kind: "finish", input: { id: "second" } }, (s, at) => ({
          ...s,
          stage: "done",
          finishedAt: at,
        }));
        const foreign = yield* Files.make(store, EnvironmentId.make("other-computer"));
        yield* foreign.refresh("second");
        expect((yield* Memory.readFile(root, other)).content).toBe(edited);
        expect((yield* Effect.flip(files.refresh("second"))).code).toBe("conflict");
        expect((yield* Memory.readFile(root, other)).content).toBe(edited);
        expect((yield* Memory.readFile(root, "archive/archive-me-任务卡-2.md")).content).toContain(
          "完成备注",
        );
      }).pipe(Effect.provideService(ServerConfig, { stateDir } as ServerConfig["Service"]));
    }).pipe(Effect.provide(Layer.merge(db, NodeServices.layer))),
);
