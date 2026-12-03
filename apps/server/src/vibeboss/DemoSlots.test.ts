import { expect, it } from "@effect/vitest";
import { CommandId, NodeId, ThreadId } from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { ensureVibeBossSchema } from "./VibeBossSchema.ts";
import * as DemoDelegation from "./DemoDelegation.ts";
import * as Slots from "./DemoSlots.ts";
import { settle } from "./DemoWorker.ts";
it.effect(
  "allocates simultaneous tasks once; handles full, cancelled, manually submitted, stale and restarted tasks",
  () =>
    Effect.gen(function* () {
      yield* ensureVibeBossSchema();
      const db = yield* SqlClient.SqlClient,
        fs = yield* FileSystem.FileSystem,
        path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped(),
        child = yield* fs.makeTempDirectoryScoped(),
        parent = ThreadId.make("parent");
      const panel = Slots.panelAt(root, parent, "codex", fs, path);
      const reserve = (i: number) =>
        Slots.reserve(db, panel, NodeId.make("task" + i), ThreadId.make("child" + i), parent);
      const [first, second, third] = yield* Effect.all(
        [reserve(1), reserve(2), reserve(3)] as const,
        { concurrency: 3 },
      );
      expect(new Set([first.slot, second.slot, third.slot]).size).toBe(3);
      expect(yield* reserve(1)).toEqual(first);
      expect((yield* reserve(4)).slot).toBe(0);
      yield* fs.makeDirectory(path.join(child, ".vibeboss/demo-out"), { recursive: true });
      const source = { cwd: child, file: Slots.outputFile(first.task_id) };
      yield* fs.writeFileString(path.join(child, source.file), "  ");
      expect((yield* Effect.result(Slots.submit(panel, first.slot, source)))._tag).toBe("Failure");
      yield* fs.writeFileString(path.join(child, source.file), "<title>First</title><p>First</p>");
      yield* settle(db, first, "waiting", child);
      expect((yield* Slots.readStatus(panel, first.slot))?.progress).toBe(0);
      yield* settle(db, first, "completed", child);
      expect(
        yield* fs.readFileString(path.join(panel.folder, String(first.slot), "index.html")),
      ).toContain("First");
      yield* fs.writeFileString(path.join(child, Slots.outputFile(second.task_id)), "partial");
      yield* settle(db, second, "cancelled", child);
      expect((yield* Slots.readStatus(panel, second.slot))?.failed).toBe(true);
      yield* fs.writeFileString(
        path.join(child, Slots.outputFile(third.task_id)),
        "<title>Manual</title>",
      );
      yield* Slots.submit(panel, third.slot, { cwd: child, file: Slots.outputFile(third.task_id) });
      yield* settle(db, third, "completed", child);
      expect((yield* Slots.readStatus(panel, third.slot))?.title).toBe("Manual");
      const fresh = yield* Slots.open(panel, { newRound: true });
      yield* settle(db, first, "completed", child);
      expect((yield* Slots.readStatus(panel, fresh!.slot))?.progress).toBe(0);
      expect((yield* Effect.result(Slots.owns(panel, first, first.slot)))._tag).toBe("Failure");
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.merge(NodeServices.layer, NodeSqliteClient.layer({ filename: ":memory:" })),
      ),
    ),
);

it("hands back the actual percent-encoded task ID in a local member's filename", () => {
  const id = "node:delegated-task:command%3Amcp%3Aexample%3Adelegate-task%3Afirst";
  expect(Slots.outputFile(id)).toBe(".vibeboss/demo-out/" + id + ".html");
  expect(Slots.outputFile(id, "\\")).toBe(
    ".vibeboss/demo-out/" + id.replaceAll("%", "%25").replaceAll(":", "%3A") + ".html",
  );
  expect(Slots.outputFile("../outside")).toMatch(/^\.vibeboss\/demo-out\/[0-9a-f]{64}\.html$/);
});

it.effect("releases a failed design reservation only when dispatch did not commit", () =>
  Effect.gen(function* () {
    yield* ensureVibeBossSchema();
    const db = yield* SqlClient.SqlClient;
    const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
    const prepare = yield* DemoDelegation.make;
    const demo = yield* prepare({
      root,
      parentId: ThreadId.make("parent"),
      commandId: CommandId.make("cmd"),
      providers: [],
      instanceId: "codex",
    });
    const rows = db<{ task_id: string }>`SELECT task_id FROM vibeboss_demo_reservations`;
    const [bound] = yield* rows;
    expect(demo.instructions).toContain(Slots.outputFile(bound!.task_id, (yield* Path.Path).sep));
    expect(demo.receipt({ taskId: bound!.task_id })).toEqual({
      taskId: bound!.task_id,
      demo: "reserved",
    });
    yield* demo.onFailure(Effect.succeed(true));
    expect(yield* rows).toHaveLength(1);
    yield* demo.onFailure(Effect.succeed(false));
    expect(yield* rows).toHaveLength(0);
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.merge(NodeServices.layer, NodeSqliteClient.layer({ filename: ":memory:" })),
    ),
  ),
);
