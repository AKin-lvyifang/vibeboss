// oxlint-disable effecttsgo/node-builtin-import -- old draft filenames are hashes of thread IDs.
import * as NodeCrypto from "node:crypto";
import { type ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as Providers from "../provider/ProviderRegistry.ts";
import * as Rules from "./VibeBoss.ts";
import * as Guide from "./RulesGuide.ts";
import * as Memory from "./PersonalMemory.ts";
import * as Drafts from "./RuleDrafts.ts";

export const recoverLegacyDrafts = Effect.fn("MemoryProposal.recoverLegacyDrafts")(function* () {
  const fs = yield* FileSystem.FileSystem,
    path = yield* Path.Path;
  const dir = path.join((yield* Rules.resolvePaths).dir, "rules-guide");
  if (!(yield* fs.exists(dir))) return;
  const names = new Set(yield* fs.readDirectory(dir));
  if (!names.size) return;
  const db = yield* SqlClient.SqlClient;
  const threads = yield* db<{
    thread_id: ThreadId;
  }>`SELECT thread_id FROM orchestration_v2_projection_threads`;
  for (const { thread_id: id } of threads) {
    if (!names.has(NodeCrypto.createHash("sha256").update(id).digest("hex") + ".json")) continue;
    yield* Effect.gen(function* () {
      const slot = yield* Drafts.read(id);
      if (slot.memory?.status === "applying")
        yield* Memory.confirm(
          id,
          slot.memory.draftId,
          yield* (yield* Providers.ProviderRegistry).getProviders,
        );
      if (slot.draft?.applying)
        yield* Guide.confirm(
          id,
          slot.draft.draftId,
          yield* (yield* Providers.ProviderRegistry).getProviders,
        );
    }).pipe(
      Effect.catch((e) =>
        Effect.logWarning("Legacy memory confirmation recovery deferred", {
          threadId: id,
          error: e._tag,
        }),
      ),
    );
  }
});
