import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type { ServerProvider, VibeBossConfig } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Config from "../config.ts";
import * as Rules from "./VibeBoss.ts";
import * as Guide from "./RulesGuide.ts";
import * as Versions from "./RulesVersions.ts";
import * as Workflow from "./RuleWorkflow.ts";
import { PREFIX } from "./TastePrompts.ts";

const initial: VibeBossConfig = {
  version: 2,
  leadRules: "Old rules",
  members: [],
  perAgent: {},
  sharedRules: "User memory",
  lead: { providerInstanceId: "codex", note: "" },
};
const providers = [
  { instanceId: "codex", driver: "codex", enabled: true },
  { instanceId: "claude", driver: "claudeAgent", enabled: true },
] as unknown as ServerProvider[];
const graph = {
  lanes: [],
  nodes: [{ id: "start", kind: "lead" as const, title: "Read rules" }],
  edges: [],
};

it.effect(
  "only applies the shown draft on explicit confirmation, retries a partial restore and preserves the latest graph",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const config = yield* Config.ServerConfig.pipe(Effect.provide(Config.layerTest(root, root)));
      yield* Effect.gen(function* () {
        const paths = yield* Rules.resolvePaths;
        expect(paths.previewOnly).toBe(true);
        yield* Versions.atomic(paths.configPath, JSON.stringify(initial));
        const id = PREFIX + "unit";
        yield* Versions.atomic(yield* Guide.guideFile(id), "null");
        const next = { ...initial, leadRules: "Updated rules" };
        const { preview } = yield* Guide.draft(id, {
          ...Versions.fields(next),
          expectedVersion: Versions.version(initial),
        });
        const assistant = {
          role: "assistant",
          text: preview,
          createdAt: { epochMilliseconds: 10 },
        };
        const confirmation = {
          role: "user",
          createdBy: "user",
          text: "就这样",
          createdAt: { epochMilliseconds: 20 },
        };
        for (const messages of [
          [assistant, { ...confirmation, text: "我还要改" }],
          [{ ...assistant, text: "Unshown draft" }, confirmation],
          [assistant, { ...confirmation, createdBy: "agent" }],
          [assistant, { ...confirmation, scheduledTaskId: "scheduled" }],
        ]) {
          expect((yield* Effect.result(Guide.write(id, messages, providers)))._tag).toBe("Failure");
        }
        expect((yield* Rules.readConfig()).leadRules).toBe(initial.leadRules);
        const wrote = yield* Guide.write(id, [assistant, confirmation], providers);
        expect(wrote.pendingFiles).toEqual([]);
        yield* Rules.persistConfig({ ...next, sharedRules: "Later edit" });
        yield* Workflow.saveGenerated(paths.dir, next, graph);
        yield* Workflow.saveGenerated(paths.dir, initial, {
          ...graph,
          nodes: [{ id: "start", kind: "lead", title: "Old graph" }],
        });
        expect(
          (yield* Workflow.workflow(paths.dir, next, true)).graph?.nodes.map((n) => n.title),
        ).toEqual(["Read rules", "带入审美记忆"]);
        const history = yield* Versions.history(paths.dir, next);
        const input = { versionId: history.versions[0]!.id, expectedVersion: wrote.version };
        // A directory in the isolated preview target makes this agent's rule file unwritable.
        const blocked = paths.target("codex");
        yield* fs.remove(blocked, { recursive: true });
        yield* fs.makeDirectory(blocked);
        const partial = yield* Guide.restore(input, providers);
        expect(partial.pendingFiles).toEqual([blocked]);
        expect(yield* fs.readFileString(paths.target("claude"))).toContain("Later edit");
        expect(yield* Rules.readConfig()).toMatchObject({
          leadRules: initial.leadRules,
          sharedRules: "Later edit",
        });
        expect((yield* Workflow.workflow(paths.dir, initial, false)).stale).toBe(true);
        yield* fs.remove(blocked, { recursive: true });
        const retried = yield* Guide.restore(input, providers);
        expect(retried).toEqual({ ...partial, pendingFiles: [] });
        expect(yield* fs.readFileString(path.join(path.dirname(blocked), "AGENTS.md"))).toContain(
          "Old rules",
        );
      }).pipe(
        Effect.provideService(Config.ServerConfig, {
          ...config,
          stateDir: root,
          devUrl: new URL("http://localhost"),
        }),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
