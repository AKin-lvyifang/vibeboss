import {
  OrchestratorMcpFailure,
  type CommandId,
  type ServerProvider,
  type ThreadId,
} from "@t3tools/contracts";
import { derive } from "@t3tools/provider-core/server/IdAllocator";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as Slots from "./DemoSlots.ts";
import { settle } from "./DemoWorker.ts";
import { demoInstructions } from "./TastePrompts.ts";

const failed = (message: string) =>
  new OrchestratorMcpFailure({ code: "orchestration_error", message });
export const make = Effect.gen(function* () {
  const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
  const filesystem = yield* Effect.serviceOption(FileSystem.FileSystem);
  const paths = yield* Effect.serviceOption(Path.Path);
  return Effect.fn("DemoDelegation.prepare")(function* (input: {
    root: string | undefined;
    parentId: ThreadId;
    commandId: CommandId;
    providers: ReadonlyArray<ServerProvider>;
    instanceId: string;
  }) {
    if (!input.root || Option.isNone(sql) || Option.isNone(filesystem) || Option.isNone(paths))
      return yield* failed("Demo reservations unavailable.");
    const db = sql.value,
      fs = filesystem.value,
      path = paths.value;
    const provider = input.providers.find((p) => p.instanceId === input.instanceId);
    const panel = Slots.panelAt(
      input.root,
      input.parentId,
      Slots.agentName(provider, input.instanceId),
      fs,
      path,
    );
    const slot = yield* Slots.reserve(
      db,
      panel,
      derive.delegatedTaskNode(input),
      derive.delegatedTaskThread(input),
      input.parentId,
      [input.instanceId, provider?.driver ?? "", provider?.displayName ?? ""],
    ).pipe(Effect.mapError(() => failed("Could not reserve a demo slot.")));
    return {
      instructions:
        "\n\n" +
        (slot.slot
          ? demoInstructions(slot.slot, Slots.outputFile(slot.task_id, path.sep))
          : "No Demo slot was reserved: this round is full. Tell the parent when handing back."),
      onFailure: <E>(hasReceipt: Effect.Effect<boolean, E>) =>
        hasReceipt.pipe(
          Effect.flatMap((committed) =>
            committed
              ? Effect.void
              : settle(db, slot, "absent", null).pipe(
                  Effect.provideService(FileSystem.FileSystem, fs),
                  Effect.provideService(Path.Path, path),
                  Effect.ignore,
                ),
          ),
        ),
      receipt: <T>(receipt: T) => ({
        ...receipt,
        demo: slot.slot ? ("reserved" as const) : ("full" as const),
      }),
    };
  });
});
