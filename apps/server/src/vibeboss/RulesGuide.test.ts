import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  ProviderInstanceId,
  EnvironmentId,
  ThreadId,
  type OrchestrationV2Command,
  type ServerProvider,
  type VibeBossConfig,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Providers from "../provider/ProviderRegistry.ts";
import * as Access from "../mcp/McpToolAccess.ts";
import * as TasteHandlers from "../mcp/toolkits/taste/handlers.ts";
import { TasteToolkit } from "../mcp/toolkits/taste/tools.ts";
import { PersonalMemoryToolkit } from "../mcp/toolkits/personalMemory/tools.ts";
import * as PersonalHandlers from "../mcp/toolkits/personalMemory/handlers.ts";
import { confirmRuleDraft } from "./ConfirmRuleDraft.ts";
import { ruleLead } from "../mcp/toolkits/ruleLead.ts";
import * as Invocation from "../mcp/McpInvocationContext.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as Threads from "../orchestration-v2/ThreadManagementService.ts";
import * as TestClock from "effect/testing/TestClock";
import * as Personal from "./PersonalMemory.ts";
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
        yield* Guide.read(id);
        const old = yield* Guide.propose(id, Versions.fields(initial));
        const latest = yield* Guide.propose(id, Versions.fields(next));
        expect(latest).toMatchObject({
          draftId: latest.draftId,
          baseVersion: Versions.version(initial),
          ...Versions.fields(next),
        });
        expect((yield* Rules.readConfig()).leadRules).toBe(initial.leadRules);
        expect((yield* Effect.result(Guide.confirm(id, old.draftId, providers)))._tag).toBe(
          "Failure",
        );
        expect(
          (yield* Effect.result(Guide.confirm(id + "other", latest.draftId, providers)))._tag,
        ).toBe("Failure");
        const wrote = yield* Guide.confirm(id, latest.draftId, providers);
        expect(wrote.pendingFiles).toEqual([]);
        yield* Rules.persistConfig({ ...next, sharedRules: "Later edit" });
        yield* Workflow.saveGenerated(paths.dir, next, graph);
        yield* Workflow.saveGenerated(paths.dir, initial, {
          ...graph,
          nodes: [{ id: "start", kind: "lead", title: "Old graph" }],
        });
        const localized = (yield* Workflow.workflow(paths.dir, next, true)).graph;
        expect(localized?.nodes.at(-1)).toEqual({ id: "taste-memory", kind: "memory" });
        expect(localized?.edges.at(-1)).toEqual({
          from: "taste-memory",
          to: "start",
          kind: "memory",
        });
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

const inPreview = <A, E, R>(test: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
    const config = yield* Config.ServerConfig.pipe(Effect.provide(Config.layerTest(root, root)));
    return yield* test.pipe(
      Effect.provideService(Config.ServerConfig, {
        ...config,
        stateDir: root,
        devUrl: new URL("http://localhost"),
      }),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it.effect("rejects interleaved page saves, then changes only the re-read fields", () =>
  inPreview(
    Effect.gen(function* () {
      const paths = yield* Rules.resolvePaths;
      yield* Versions.atomic(paths.configPath, JSON.stringify(initial));
      const first = yield* Rules.getState([]),
        second = yield* Rules.getState([]);
      const id = PREFIX + "stale";
      yield* Versions.atomic(yield* Guide.guideFile(id), "null");
      yield* Guide.read(id);
      const oldDraft = yield* Guide.propose(id, Versions.fields(initial));
      const saved = yield* Personal.saveUserConfig(
        { expectedVersion: first.configVersion, patch: { leadRules: "New rules" } },
        [],
      );
      expect(saved.configVersion).not.toBe(second.configVersion);
      expect((yield* Effect.result(Guide.confirm(id, oldDraft.draftId, [])))._tag).toBe("Failure");
      const stale = yield* Effect.result(
        Personal.saveUserConfig(
          { expectedVersion: second.configVersion, patch: { sharedRules: "New memory" } },
          [],
        ),
      );
      expect(stale).toMatchObject({ _tag: "Failure", failure: { code: "config_conflict" } });
      expect((yield* Rules.readConfig()).sharedRules).toBe(initial.sharedRules);
      const fresh = yield* Rules.getState([]);
      const final = yield* Personal.saveUserConfig(
        { expectedVersion: fresh.configVersion, patch: { sharedRules: "New memory" } },
        [],
      );
      expect(final.config).toEqual({
        ...initial,
        leadRules: "New rules",
        sharedRules: "New memory",
      });
      expect((yield* Rules.getState([])).configVersion).toBe(final.configVersion);
    }),
  ),
);

it.effect(
  "merges agent declarations after another window saves, including individual deletions",
  () =>
    inPreview(
      Effect.gen(function* () {
        const paths = yield* Rules.resolvePaths;
        yield* Versions.atomic(
          paths.configPath,
          JSON.stringify({
            ...initial,
            perAgent: { codex: "old", claude: "old", hermes: "remove", agy: "keep" },
          }),
        );
        const first = yield* Rules.getState([]),
          second = yield* Rules.getState([]);
        yield* Personal.saveUserConfig(
          { expectedVersion: first.configVersion, patch: { perAgent: { codex: "first window" } } },
          [],
        );
        const patch = { perAgent: { claude: "", hermes: null } };
        const stale = yield* Effect.result(
          Personal.saveUserConfig({ expectedVersion: second.configVersion, patch }, []),
        );
        expect(stale).toMatchObject({ _tag: "Failure", failure: { code: "config_conflict" } });
        const fresh = yield* Rules.getState([]);
        yield* Personal.saveUserConfig({ expectedVersion: fresh.configVersion, patch }, []);
        expect((yield* Rules.readConfig()).perAgent).toEqual({
          codex: "first window",
          claude: "",
          agy: "keep",
        });
      }),
    ),
);

it.effect("retries the same failed workflow after a cooldown and caches its successful graph", () =>
  inPreview(
    Effect.gen(function* () {
      const paths = yield* Rules.resolvePaths;
      yield* Versions.atomic(paths.configPath, JSON.stringify(initial));
      let attempts = 0;
      const generate = yield* Workflow.generationQueue(paths.dir, () =>
        ++attempts === 1
          ? Effect.fail(Versions.error("offline"))
          : Effect.succeed(JSON.stringify(graph)),
      );
      yield* Workflow.workflow(paths.dir, initial, false);
      yield* generate;
      expect(attempts).toBe(1);
      expect((yield* Workflow.workflow(paths.dir, initial, false)).failed).toBe(true);
      yield* TestClock.adjust("59 seconds");
      expect((yield* Workflow.workflow(paths.dir, initial, false)).generating).toBe(false);
      yield* TestClock.adjust("1 second");
      expect((yield* Workflow.workflow(paths.dir, initial, false)).generating).toBe(true);
      yield* generate;
      expect(yield* Workflow.workflow(paths.dir, initial, false)).toMatchObject({
        graph,
        failed: false,
      });
      expect(attempts).toBe(2);
    }),
  ),
);

it.effect("draws saved rules after a quiet period, or at once on request", () =>
  inPreview(
    Effect.gen(function* () {
      const paths = yield* Rules.resolvePaths;
      let attempts = 0;
      const generate = yield* Workflow.generationQueue(paths.dir, () => {
        attempts++;
        return Effect.succeed(JSON.stringify(graph));
      });
      const save = (config: VibeBossConfig) =>
        Versions.atomic(paths.configPath, JSON.stringify(config)).pipe(
          Effect.tap(() => Effect.sync(() => Versions.onChange.get(paths.dir)?.(config))),
        );
      const edited = { ...initial, leadRules: initial.leadRules + "\n改一下" };
      yield* save(edited);
      const drawing = yield* Effect.forkChild(generate);
      yield* TestClock.adjust("2 minutes");
      yield* save(edited);
      yield* TestClock.adjust("2 minutes");
      expect(attempts).toBe(0);
      expect(yield* Workflow.workflow(paths.dir, edited, false)).toMatchObject({
        stale: true,
        scheduled: true,
        generating: false,
      });
      yield* TestClock.adjust("1 minute");
      yield* Fiber.join(drawing);
      expect(attempts).toBe(1);
      expect((yield* Workflow.workflow(paths.dir, edited, false)).graph).toEqual(graph);

      const again = { ...edited, leadRules: edited.leadRules + "\n再改" };
      yield* save(again);
      // A page that read the old rules before the save must not replace the queued draw.
      yield* Workflow.workflow(paths.dir, edited, false);
      yield* Workflow.redraw(paths.dir);
      // Saving again right after asking keeps the draw immediate; it reads the newest rules.
      yield* save(again);
      expect((yield* Workflow.workflow(paths.dir, again, false)).generating).toBe(true);
      yield* generate;
      expect(attempts).toBe(2);
      expect((yield* Workflow.workflow(paths.dir, again, false)).stale).toBe(false);

      // Drawing on request redraws even a chart that is already up to date, such as after the
      // memory model changed.
      yield* Workflow.redraw(paths.dir);
      yield* generate;
      expect(attempts).toBe(3);
    }),
  ),
);

it.effect("draws the latest saved rules even when a stale page asks first", () =>
  inPreview(
    Effect.gen(function* () {
      const paths = yield* Rules.resolvePaths;
      const drawn: string[] = [];
      const generate = yield* Workflow.generationQueue(paths.dir, (prompt) => {
        drawn.push(prompt);
        return Effect.succeed(JSON.stringify(graph));
      });
      const a = { ...initial, leadRules: initial.leadRules + "\nA" };
      const b = { ...initial, leadRules: initial.leadRules + "\nB" };
      yield* Versions.atomic(paths.configPath, JSON.stringify(b));
      Versions.onChange.get(paths.dir)?.(b);
      // The page read A just before B was saved.
      yield* Workflow.workflow(paths.dir, a, false);
      const drawing = yield* Effect.forkChild(generate);
      yield* TestClock.adjust("3 minutes");
      yield* Fiber.join(drawing);
      expect(drawn).toHaveLength(1);
      expect(drawn[0]).toContain("\\nB");
      expect((yield* Workflow.workflow(paths.dir, b, false)).stale).toBe(false);
    }),
  ),
);

const decodeAppend = Schema.decodeUnknownOption(
  Schema.toCodecJson(TasteToolkit.tools.vibeboss_rules_append.parametersSchema),
);
const writer = { author: "agent" as const, source: "Example", threadId: "ordinary" };
const team = [
  {
    id: "editor",
    name: "Editor",
    providerInstanceId: "codex",
    model: "m",
    effort: "high",
    speed: "fast",
    note: "Review",
  },
];
it.effect(
  "restores a historical team from chat only after confirmation, including in auto mode",
  () =>
    inPreview(
      Effect.gen(function* () {
        const paths = yield* Rules.resolvePaths;
        yield* Versions.atomic(
          paths.configPath,
          JSON.stringify({ ...initial, members: team, leadRulesWriteMode: "auto" }),
        );
        yield* Rules.persistConfig({
          ...initial,
          members: [],
          leadRules: "New rules",
          leadRulesWriteMode: "auto",
        });
        const cfg = yield* Guide.read("ordinary"),
          history = yield* Versions.history(paths.dir, cfg);
        const draft = yield* Guide.proposeRestore("ordinary", {
          versionId: history.versions[0]!.id,
          expectedVersion: history.version,
        });
        expect(draft.changes).toContain("speed=fast");
        expect((yield* Rules.readConfig()).members).toEqual([]);
        yield* Guide.confirm("ordinary", draft.draftId, []);
        expect((yield* Rules.readConfig()).members).toEqual(team);
      }),
    ),
);
it.effect("only the configured lead in a non-delegated conversation can access rule changes", () =>
  inPreview(
    Effect.gen(function* () {
      yield* Rules.persistConfig(initial);
      const threadId = ThreadId.make("ordinary");
      const check = (instance: string, subagent: boolean, delegated: boolean) =>
        ruleLead.pipe(
          Effect.provideService(Invocation.McpInvocationContext, {
            environmentId: EnvironmentId.make("local"),
            issuedAt: 0,
            capabilities: new Set(["orchestration"] as const),
            requestNamespace: "example",
            client: undefined,
            thread: {
              threadId,
              providerSessionId: "test",
              providerInstanceId: ProviderInstanceId.make(instance),
              subagent,
            },
          }),
          Effect.provide(
            Layer.mock(Threads.ThreadManagementService)({
              getThreadShell: (id) =>
                Effect.succeed({
                  ...liveThreadShell(id),
                  lineage: {
                    rootThreadId: id,
                    parentThreadId: delegated ? id : null,
                    relationshipToParent: delegated ? "subagent" : null,
                  },
                }),
            }),
          ),
          Effect.result,
        );
      expect((yield* check("codex", false, false))._tag).toBe("Success");
      for (const flags of [
        ["claude", false, false],
        ["codex", true, false],
        ["codex", false, true],
      ] as const) {
        expect((yield* check(flags[0], flags[1], flags[2]))._tag).toBe("Failure");
      }
    }),
  ),
);
it.effect(
  "defaults to immediate personal edits and confirmed global rules; append preserves latest text and team",
  () =>
    inPreview(
      Effect.gen(function* () {
        yield* Rules.persistConfig({ ...initial, members: team });
        const direct = yield* Personal.update({ add: ["Likes birds"] }, writer, []);
        expect(direct.status).toBe("saved");
        expect((yield* Rules.readConfig()).sharedRules).toContain("Likes birds");
        expect((yield* Effect.result(Guide.append("ordinary", { text: "One" }, [])))._tag).toBe(
          "Failure",
        );
        expect(
          (yield* Effect.result(Guide.propose("ordinary", { leadRules: "Edited" })))._tag,
        ).toBe("Failure");
        const current = yield* Guide.read("ordinary");
        const proposal = yield* Guide.propose("ordinary", { leadRules: "Edited" });
        expect(proposal.members).toEqual(team);
        expect(proposal.changes).toContain("- Old rules");
        yield* Guide.confirm("ordinary", proposal.draftId, []);
        expect((yield* Rules.readConfig()).members).toEqual(team);
        yield* Guide.read("ordinary");
        const diff = yield* Guide.propose("ordinary", {
          leadRules: "Edited",
          members: [{ ...team[0]!, model: "other", effort: "low", speed: "standard" }],
        });
        for (const value of [
          "model=m",
          "model=other",
          "effort=high",
          "effort=low",
          "speed=fast",
          "speed=standard",
        ])
          expect(diff.changes).toContain(value);
        yield* Rules.persistConfig({ ...current, leadRules: "Latest", leadRulesWriteMode: "auto" });
        expect((yield* Effect.result(Guide.confirm("ordinary", diff.draftId, [])))._tag).toBe(
          "Failure",
        );
        for (const extra of [{ members: [] }, { leadRules: "replacement" }, { remove: "Latest" }]) {
          const input = { text: "Addition", ...extra };
          expect(decodeAppend(input)._tag).toBe("None");
          expect((yield* Effect.result(Guide.append("ordinary", input, [])))._tag).toBe("Failure");
        }
        const append = Guide.append("ordinary", { text: "Addition" }, []);
        yield* Effect.all([append, append], { concurrency: "unbounded" });
        expect(yield* Rules.readConfig()).toMatchObject({
          leadRules: "Latest\nAddition",
          members: team,
        });
        const history = yield* Versions.history(
          (yield* Rules.resolvePaths).dir,
          yield* Rules.readConfig(),
        );
        expect(history.versions.map((v) => v.append)).toContainEqual({
          threadId: "ordinary",
          text: "Addition",
        });
      }),
    ),
);
it.effect(
  "only applies the latest personal draft on its ID-bound confirmation and logs concurrent retries once",
  () =>
    inPreview(
      Effect.gen(function* () {
        yield* Rules.persistConfig({ ...initial, personalMemoryWriteMode: "manual" });
        yield* Guide.read(writer.threadId);
        const propose = () =>
          Personal.update({ add: ["Likes birds"], remove: ["User memory"] }, writer, []);
        const pending = yield* propose();
        if (pending.status !== "pending") throw new Error("expected pending");
        expect(pending.changes).toContain("- User memory");
        expect(pending.changes).toContain("+ - Likes birds");
        expect((yield* Rules.readConfig()).sharedRules).toBe("User memory");
        expect((yield* Personal.getState()).log).toEqual([]);
        const rules = yield* Guide.propose(writer.threadId, { leadRules: "Revised" });
        expect(
          (yield* Effect.result(Personal.confirm(writer.threadId, pending.draftId, [])))._tag,
        ).toBe("Failure");
        const latest = yield* propose();
        if (latest.status !== "pending") throw new Error("expected pending");
        expect((yield* Effect.result(Guide.confirm(writer.threadId, rules.draftId, [])))._tag).toBe(
          "Failure",
        );
        expect((yield* Effect.result(Personal.confirm("other", latest.draftId, [])))._tag).toBe(
          "Failure",
        );
        const apply = Personal.confirm(writer.threadId, latest.draftId, []);
        const results = yield* Effect.all([apply, apply], { concurrency: "unbounded" });
        expect(results[0]).toEqual(results[1]);
        expect(
          (yield* Personal.getState()).log.map((entry) => entry.action ?? entry.author),
        ).toEqual(["agent", "baseline"]);
        expect((yield* Rules.readConfig()).sharedRules).toBe("- Likes birds\n");
      }),
    ),
);
it.effect(
  "invalidates pending personal memory on edits or a mode switch even after switching back",
  () =>
    inPreview(
      Effect.gen(function* () {
        yield* Rules.persistConfig({ ...initial, personalMemoryWriteMode: "manual" });
        const pending = yield* Personal.update({ add: ["Likes birds"] }, writer, []);
        if (pending.status !== "pending") throw new Error("expected pending");
        const apply = Personal.confirm(writer.threadId, pending.draftId, []);
        yield* Rules.persistConfig({
          ...initial,
          sharedRules: "Newer",
          personalMemoryWriteMode: "manual",
        });
        expect((yield* Effect.result(apply))._tag).toBe("Failure");
        const second = yield* Personal.update({ add: ["Likes birds"] }, writer, []);
        if (second.status !== "pending") throw new Error("expected pending");
        for (const mode of ["auto", "manual"] as const) {
          const state = yield* Rules.getState([]);
          yield* Personal.saveUserConfig(
            { patch: { personalMemoryWriteMode: mode }, expectedVersion: state.configVersion },
            [],
          );
          expect(
            (yield* Effect.result(Personal.confirm(writer.threadId, second.draftId, [])))._tag,
          ).toBe("Failure");
        }
        expect((yield* Rules.readConfig()).sharedRules).toBe("Newer");
      }),
    ),
);

it.effect(
  "offers the interview only in a guide and rejects non-lead writes through the registered tools",
  () =>
    inPreview(
      Effect.gen(function* () {
        yield* Rules.persistConfig(initial);
        const toolkit = yield* TasteToolkit.pipe(
          Effect.provide(Access.HandlersLayer.layer(TasteHandlers.layer)),
        );
        for (const [id, provider] of [
          ["ordinary", "codex"],
          [PREFIX + "example", "codex"],
          ["ordinary", "other"],
        ] as const) {
          const scope: Invocation.McpInvocationScope = {
            environmentId: EnvironmentId.make("local"),
            issuedAt: 0,
            capabilities: new Set(["orchestration"]),
            requestNamespace: "example",
            client: undefined,
            thread: {
              threadId: ThreadId.make(id),
              providerSessionId: "test",
              providerInstanceId: ProviderInstanceId.make(provider),
            },
          };
          const deps = Layer.mergeAll(
            Layer.succeed(Invocation.McpInvocationContext, scope),
            Layer.mock(Threads.ThreadManagementService)({
              getThreadShell: (threadId) =>
                Effect.succeed({
                  ...liveThreadShell(threadId),
                  providerInstanceId: ProviderInstanceId.make(provider),
                  modelSelection: {
                    instanceId: ProviderInstanceId.make(provider),
                    model: "example",
                  },
                }),
            }),
            Layer.mock(Providers.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
            NodeSqliteClient.layer({ filename: ":memory:" }),
          );
          const read = yield* toolkit
            .handle("vibeboss_rules_read", {})
            .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(deps));
          if (provider === "codex") {
            const original = {
              ...initial,
              personalMemoryWriteMode: "manual" as const,
              leadRules: "春".repeat(50000),
            };
            yield* Rules.persistConfig(original);
            yield* Guide.read(id);
            const draft = yield* Guide.propose(id, { leadRules: "秋".repeat(50000) });
            expect(new TextEncoder().encode(draft.changes).length).toBeGreaterThan(256 * 1024);
            const write = yield* toolkit
              .handle("vibeboss_rules_write", { draftId: draft.draftId })
              .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(deps));
            expect(write.at(-1)?.result).toMatchObject({
              code: "invalid_request",
              message: expect.stringContaining("卡片"),
            });
            const click = confirmRuleDraft(
              { threadId: ThreadId.make(id), draftId: draft.draftId },
              [],
            ).pipe(
              Effect.provide(
                Layer.mock(Orchestrator.OrchestratorV2)({
                  getThreadShell: (thread) => Effect.succeed(liveThreadShell(thread)),
                  dispatch: () => Effect.succeed({} as never),
                }),
              ),
              Effect.result,
            );
            expect((yield* click)._tag).toBe("Failure");
            expect(yield* Rules.readConfig()).toEqual(original);
            const memory = yield* Personal.update(
              { add: ["Likes birds"] },
              { ...writer, threadId: id },
              [],
            );
            if (memory.status !== "pending") throw new Error("expected draft");
            const memoryToolkit = yield* PersonalMemoryToolkit.pipe(
              Effect.provide(Access.HandlersLayer.layer(PersonalHandlers.layer)),
            );
            const attempt = yield* memoryToolkit
              .handle("personal_memory_confirm", { draftId: memory.draftId })
              .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(deps));
            expect(attempt.at(-1)?.result).toMatchObject({
              code: "invalid_request",
              message: expect.stringContaining("卡片"),
            });
            expect(yield* Rules.readConfig()).toEqual(original);
            expect((yield* Personal.getState()).log).toEqual([]);
            const result = read.at(-1)?.result;
            expect(result).toMatchObject({ leadRulesWriteMode: "manual" });
            if (id === "ordinary") expect(result).not.toHaveProperty("instructions");
            else expect(result).toHaveProperty("instructions", expect.stringContaining("最多五题"));
          } else {
            const write = yield* toolkit
              .handle("vibeboss_rules_write", { draftId: "d" })
              .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(deps));
            for (const call of [read, write])
              expect(call.at(-1)?.result).toMatchObject({
                code: "invalid_request",
                message: expect.stringContaining("configured lead"),
              });
          }
        }
      }),
    ),
);

it.effect("never revives drafts when the lead mode, rules or personal memory changes back", () =>
  inPreview(
    Effect.gen(function* () {
      const cfg = { ...initial, personalMemoryWriteMode: "manual" as const, members: team };
      yield* Rules.persistConfig(cfg);
      for (const patch of [
        { leadRulesWriteMode: "auto" as const },
        { leadRules: "Temporary" },
        { members: [] },
      ]) {
        yield* Guide.read("ordinary");
        const draft = yield* Guide.propose("ordinary", { leadRules: "", members: [] });
        yield* Rules.persistConfig({ ...cfg, ...patch });
        yield* Rules.persistConfig(cfg);
        expect((yield* Effect.result(Guide.confirm("ordinary", draft.draftId, [])))._tag).toBe(
          "Failure",
        );
        expect(yield* Rules.readConfig()).toEqual(cfg);
      }
      const memory = yield* Personal.update({ add: ["Likes birds"] }, writer, []);
      if (memory.status !== "pending") throw new Error("expected draft");
      yield* Rules.persistConfig({ ...cfg, sharedRules: "Temporary" });
      yield* Rules.persistConfig(cfg);
      expect(
        (yield* Effect.result(Personal.confirm(writer.threadId, memory.draftId, [])))._tag,
      ).toBe("Failure");
      expect((yield* Personal.getState()).log).toEqual([]);
    }),
  ),
);

it.effect(
  "card confirmation sends system receipts for both outcomes and writes once on concurrent clicks",
  () =>
    inPreview(
      Effect.gen(function* () {
        const threadId = ThreadId.make(writer.threadId);
        const receipts: Extract<OrchestrationV2Command, { type: "message.dispatch" }>[] = [];
        const deps = Layer.mock(Orchestrator.OrchestratorV2)({
          getThreadShell: (id) => Effect.succeed(liveThreadShell(id)),
          dispatch: (command) =>
            Effect.sync(() => {
              if (command.type !== "message.dispatch") throw new Error("expected receipt");
              receipts.push(command);
            }).pipe(Effect.as({} as never)),
        });
        yield* Rules.persistConfig({ ...initial, personalMemoryWriteMode: "manual" });
        yield* Guide.read(threadId);
        const rules = yield* Guide.propose(threadId, { leadRules: "Revised" });
        const memory = yield* Personal.update({ add: ["Likes birds"] }, writer, []);
        if (memory.status !== "pending") throw new Error("expected draft");
        const delegated = Layer.mock(Orchestrator.OrchestratorV2)({
          getThreadShell: (id) =>
            Effect.succeed({
              ...liveThreadShell(id),
              lineage: {
                rootThreadId: ThreadId.make("parent"),
                parentThreadId: ThreadId.make("parent"),
                relationshipToParent: "subagent",
              },
            }),
        });
        expect(
          yield* confirmRuleDraft({ threadId, draftId: memory.draftId }, []).pipe(
            Effect.provide(delegated),
            Effect.flip,
          ),
        ).toMatchObject({ detail: expect.stringContaining("主控会话") });
        expect((yield* Personal.getState()).log).toEqual([]);
        const click = (draftId: string) =>
          confirmRuleDraft({ threadId, draftId }, []).pipe(Effect.provide(deps));
        expect((yield* Effect.result(click(rules.draftId)))._tag).toBe("Failure");
        expect(receipts[0]).toMatchObject({
          threadId,
          createdBy: "agent",
          creationSource: "server",
          dispatchMode: { type: "queue_after_active" },
          notification: {
            source: { kind: "system" },
            outcome: "failed",
            summary: expect.stringContaining("最新展示的草稿"),
          },
          text: expect.stringContaining("最新展示的草稿"),
        });
        const apply = click(memory.draftId);
        yield* Effect.all([apply, apply], { concurrency: "unbounded" });
        expect(
          (yield* Personal.getState()).log.map((entry) => entry.action ?? entry.author),
        ).toEqual(["agent", "baseline"]);
        expect(receipts[1]).toMatchObject({
          threadId,
          createdBy: "agent",
          creationSource: "server",
          dispatchMode: { type: "queue_after_active" },
          notification: {
            source: { kind: "system" },
            outcome: "completed",
            summary: "个人记忆已保存。",
          },
          text: expect.stringContaining("个人记忆已保存"),
        });
        expect(receipts[2]).toEqual(receipts[1]);
        yield* Guide.read(threadId);
        const latest = yield* Guide.propose(threadId, { leadRules: "Revised" });
        const history = () =>
          Effect.gen(function* () {
            return yield* Versions.history(
              (yield* Rules.resolvePaths).dir,
              yield* Rules.readConfig(),
            );
          });
        const before = (yield* history()).versions.length;
        const saveRules = click(latest.draftId);
        yield* Effect.all([saveRules, saveRules], { concurrency: "unbounded" });
        expect((yield* history()).versions).toHaveLength(before + 1);
        expect(receipts.at(-1)?.text).toContain("主控规则已保存");
      }),
    ),
);

it.effect(
  "a failed receipt logs a warning and preserves the confirmation result on both outcomes",
  () =>
    inPreview(
      Effect.gen(function* () {
        const threadId = ThreadId.make(writer.threadId);
        const warnings: unknown[] = [];
        const deps = Layer.merge(
          Layer.mock(Orchestrator.OrchestratorV2)({
            getThreadShell: (id) => Effect.succeed(liveThreadShell(id)),
            dispatch: (command) =>
              Effect.fail(
                new Orchestrator.OrchestratorDispatchError({
                  commandId: command.commandId,
                  commandType: command.type,
                  cause: "Receipt unavailable",
                }),
              ),
          }),
          Logger.layer(
            [
              Logger.make(({ message, logLevel }) => {
                if (logLevel === "Warn") warnings.push(message);
              }),
            ],
            { mergeWithExisting: false },
          ),
        );
        yield* Rules.persistConfig({ ...initial, personalMemoryWriteMode: "manual" });
        yield* Guide.read(threadId);
        const stale = yield* Guide.propose(threadId, { leadRules: "Old draft" });
        const memory = yield* Personal.update({ add: ["Likes birds"] }, writer, []);
        if (memory.status !== "pending") throw new Error("expected draft");
        const click = (draftId: string) =>
          confirmRuleDraft({ threadId, draftId }, []).pipe(Effect.provide(deps));
        expect((yield* Effect.flip(click(stale.draftId))).detail).toContain("最新展示的草稿");
        expect(yield* click(memory.draftId)).toBeNull();
        expect((yield* Rules.readConfig()).sharedRules).toContain("Likes birds");
        expect(yield* click(memory.draftId)).toBeNull();
        expect(
          (yield* Personal.getState()).log.map((entry) => entry.action ?? entry.author),
        ).toEqual(["agent", "baseline"]);
        const latest = yield* Guide.propose(threadId, { leadRules: "Revised" });
        expect(yield* click(latest.draftId)).toMatchObject({
          version: expect.any(String),
          pendingFiles: [],
        });
        expect((yield* Rules.readConfig()).leadRules).toBe("Revised");
        expect(warnings).toHaveLength(4);
      }),
    ),
);
