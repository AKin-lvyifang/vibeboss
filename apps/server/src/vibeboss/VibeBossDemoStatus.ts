// oxlint-disable effecttsgo/node-builtin-import -- compact version IDs for bounded status snapshots.
import * as NodeCrypto from "node:crypto";
import {
  demoFolderPath,
  demoStatusPath,
  parseDemoStatus,
  sameDemoSlots,
  VIBEBOSS_DEMO_SLOTS,
  type SlotStatus,
  type VibeBossDemoSnapshot,
  type VibeBossDemoSubscribeInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as WorkspaceFileSystem from "../workspace/WorkspaceFileSystem.ts";
import * as Slots from "./DemoSlots.ts";

const read = Effect.fn("VibeBossDemoStatus.read")(function* (
  fs: WorkspaceFileSystem.WorkspaceFileSystem["Service"],
  input: VibeBossDemoSubscribeInput,
  previous: VibeBossDemoSnapshot,
) {
  const results = yield* Effect.forEach(
    VIBEBOSS_DEMO_SLOTS,
    (slot) =>
      fs
        .readFile({
          cwd: input.cwd,
          relativePath: demoStatusPath(input.threadId, slot),
          allowMissing: true,
        })
        .pipe(
          Effect.map((file): SlotStatus | null => {
            if (file.exists === false) return null;
            const version = NodeCrypto.createHash("sha256")
              .update(file.contents.trim())
              .digest("hex");
            const status = parseDemoStatus(file.contents, version);
            return status === null ? null : { slot, status };
          }),
          Effect.orElseSucceed(() => previous.slots.find((item) => item.slot === slot) ?? null),
        ),
    { concurrency: VIBEBOSS_DEMO_SLOTS.length },
  );
  return { slots: results.filter((entry) => entry !== null) } satisfies VibeBossDemoSnapshot;
});

export const subscribe = (input: VibeBossDemoSubscribeInput) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const fs = yield* WorkspaceFileSystem.WorkspaceFileSystem;
      const path = yield* Path.Path;
      const folder = path.resolve(input.cwd, demoFolderPath(input.threadId));
      const initial: VibeBossDemoSnapshot = { slots: [] };
      return Slots.statusChanges(folder).pipe(
        Stream.scanEffect(
          () => initial,
          (previous) => Slots.locked(folder, read(fs, input, previous)),
        ),
        Stream.drop(1),
        Stream.changesWith((previous, next) => sameDemoSlots(previous.slots, next.slots)),
      );
    }),
  );
