import { expect, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { SUPER_AGENT_METHODS as M } from "@t3tools/contracts/vibebossSuperAgent";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import {
  makeMcpTestBaseLayer,
  makeScriptedProviderAdapter,
} from "../../../testkit/McpToolkitSupport.ts";
import { CodexProviderCapabilities } from "../../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import { OrchestratorV2 } from "../../orchestration-v2/Orchestrator.ts";
import * as Adapters from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import { ensureVibeBossSchema } from "../VibeBossSchema.ts";
import * as Cards from "../taskCards/TaskCards.ts";
import * as Host from "./Host.ts";
import { projectId, root, threadId } from "./Identity.ts";

const instanceId = ProviderInstanceId.make("codex");
const adapter = makeScriptedProviderAdapter({
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  model: "mini",
  cwd: ".",
  capabilities: CodexProviderCapabilities,
  turns: [],
});
const env = makeMcpTestBaseLayer({
  prefix: "super-agent-first-open-",
  adapterRegistry: Adapters.layerFromAdapters([adapter]),
});

it.effect(
  "launches one dedicated root thread on concurrent first opens and reuses it on recovery",
  () =>
    Effect.gen(function* () {
      yield* ensureVibeBossSchema();
      const cards = yield* Cards.make();
      yield* Host.make(cards).pipe(
        Effect.provideService(ProviderRegistry, {
          getProviders: Effect.succeed([
            {
              driver: "codex",
              instanceId,
              enabled: true,
              installed: true,
              models: [{ slug: "mini" }],
            },
          ]),
        } as unknown as ProviderRegistry["Service"]),
      );
      const projects = yield* ProjectService;
      const engine = yield* OrchestratorV2;
      const sql = yield* SqlClient.SqlClient;
      const threads = sql`SELECT thread_id FROM orchestration_v2_projection_threads WHERE project_id=${projectId}`;
      const open = cards.agent.handlers[M.vibebossSuperAgentOpen];
      expect(Option.isNone(yield* projects.getById(projectId))).toBe(true);
      expect(yield* threads).toHaveLength(0);
      const opened = yield* Effect.all([open(), open()], { concurrency: 2 });
      expect(opened.map((s) => s.threadId)).toEqual([threadId, threadId]);
      expect(yield* threads).toHaveLength(1);
      const project = Option.getOrThrow(yield* projects.getById(projectId));
      const dir = yield* root;
      expect(project.workspaceRoot).toBe(dir);
      expect(yield* (yield* FileSystem.FileSystem).exists(dir)).toBe(true);
      expect(yield* engine.getThreadShell(threadId)).toMatchObject({
        projectId,
        worktreePath: null,
      });

      // Recover after a launch whose host identity was not yet persisted.
      yield* cards.agent.update((s) => ({ ...s, projectId: null, threadId: null }));
      expect((yield* open()).threadId).toBe(threadId);
      expect(yield* threads).toHaveLength(1);
    }).pipe(Effect.scoped, Effect.provide(env)),
);
