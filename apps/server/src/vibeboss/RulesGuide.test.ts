import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type { ServerProvider, VibeBossConfig } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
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
        expect(latest).toEqual({
          draftId: latest.draftId,
          baseVersion: Versions.version(initial),
          ...Versions.fields(next),
        });
        const confirmation = {
          role: "user",
          createdBy: "user",
          text: "就这样",
          createdAt: { epochMilliseconds: 20 },
        };
        for (const messages of [
          [{ ...confirmation, text: "我还要改" }],
          [{ ...confirmation, createdAt: { epochMilliseconds: 0 } }],
          [{ ...confirmation, context: { guest: { name: "Guest" } } }],
          [{ ...confirmation, createdBy: "agent" }],
          [{ ...confirmation, scheduledTaskId: "scheduled" }],
        ]) {
          expect(
            (yield* Effect.result(Guide.write(id, latest.draftId, messages, providers)))._tag,
          ).toBe("Failure");
        }
        expect((yield* Rules.readConfig()).leadRules).toBe(initial.leadRules);
        expect(
          (yield* Effect.result(Guide.write(id, old.draftId, [confirmation], providers)))._tag,
        ).toBe("Failure");
        expect(
          (yield* Effect.result(
            Guide.write(id + "other", latest.draftId, [confirmation], providers),
          ))._tag,
        ).toBe("Failure");
        const wrote = yield* Guide.write(id, latest.draftId, [confirmation], providers);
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
      expect(
        (yield* Effect.result(
          Guide.write(
            id,
            oldDraft.draftId,
            [
              {
                role: "user",
                createdBy: "user",
                text: "就这样",
                createdAt: { epochMilliseconds: 100 },
              },
            ],
            [],
          ),
        ))._tag,
      ).toBe("Failure");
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
