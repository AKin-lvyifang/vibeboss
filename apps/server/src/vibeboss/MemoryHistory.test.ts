import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProviderInstanceId, type ServerProvider, type VibeBossConfig } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as Config from "../config.ts";
import * as Personal from "./PersonalMemory.ts";
import * as History from "./PersonalMemoryHistory.ts";
import * as Guide from "./RulesGuide.ts";
import * as Versions from "./RulesVersions.ts";
import * as Rules from "./VibeBoss.ts";
import { ensureVibeBossSchema } from "./VibeBossSchema.ts";

const initial: VibeBossConfig = {
  version: 2,
  sharedRules: "# Profile\n\n- Use short paragraphs.  \n\n",
  perAgent: {},
  members: [],
  leadRules: "A",
  lead: { providerInstanceId: "codex", note: "" },
  leadRulesWriteMode: "auto",
};
const providers = [
  { instanceId: "codex", driver: "codex", enabled: true },
] as unknown as ServerProvider[];
const preview = <A, E, R>(test: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped();
    const config = yield* Config.ServerConfig.pipe(Effect.provide(Config.layerTest(root, root)));
    return yield* Effect.gen(function* () {
      yield* Versions.atomic((yield* Rules.resolvePaths).configPath, JSON.stringify(initial));
      return yield* test;
    }).pipe(
      Effect.provideService(Config.ServerConfig, {
        ...config,
        stateDir: root,
        devUrl: new URL("http://localhost"),
      }),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it.effect(
  "restores exact text after clearing or reordering, and repairs a failed snapshot and partial sync on the same request",
  () =>
    preview(
      Effect.gen(function* () {
        const paths = yield* Rules.resolvePaths,
          path = yield* Path.Path,
          fs = yield* FileSystem.FileSystem;
        const legacy = {
          id: "legacy",
          at: "2026-01-01",
          author: "agent",
          source: "thread",
          added: ["other"],
          removed: [],
        };
        yield* Versions.atomic(
          path.join(paths.dir, "personal-memory.jsonl"),
          JSON.stringify(legacy) + "\n",
        );
        const save = (sharedRules: string) =>
          Effect.gen(function* () {
            return yield* Personal.saveUserConfig(
              {
                patch: { sharedRules },
                expectedVersion: (yield* Rules.getState([])).configVersion,
              },
              [],
            );
          });
        const doc = "- One\n- Two \n";
        yield* save(doc);
        yield* save("- Two \n- One\n");
        yield* save("");
        const state = yield* Personal.getState();
        const [empty, reordered, first, baseline, old] = state.log;
        expect(old).toMatchObject({ canRestore: false });
        expect(baseline).toMatchObject({ action: "baseline", canRestore: true });
        expect(reordered).toMatchObject({ added: [], removed: [], canRestore: true });
        expect(
          (yield* Personal.getState({ previewEntryId: first!.id })).restorePreview?.added,
        ).toEqual(["- One", "- Two "]);
        for (const id of [old!.id, "missing"]) {
          expect(
            (yield* Effect.result(
              Personal.restore({ entryId: id, expectedRevision: state.revision }, []),
            ))._tag,
          ).toBe("Failure");
        }
        const input = { entryId: first!.id, expectedRevision: state.revision };
        const receipt = Versions.restoreRevision(input.expectedRevision, input.entryId);
        const targetFile = path.join(paths.dir, "personal-memory-history", receipt + ".md");
        yield* fs.makeDirectory(targetFile);
        expect((yield* Effect.result(Personal.restore(input, providers)))._tag).toBe("Failure");
        expect((yield* Rules.readConfig()).sharedRules).toBe(doc);
        yield* fs.remove(targetFile);
        const blocked = paths.target("codex");
        yield* fs.makeDirectory(blocked, { recursive: true });
        expect(yield* Personal.restore(input, providers)).toEqual({
          revision: receipt,
          pendingFiles: [blocked],
        });
        yield* fs.remove(blocked);
        expect(yield* Personal.restore(input, providers)).toEqual({
          revision: receipt,
          pendingFiles: [],
        });
        expect(yield* fs.readFileString(blocked)).toContain("- One\n- Two");
        const after = yield* Personal.getState();
        expect(after.log.filter((entry) => entry.action === "restore")).toEqual([
          expect.objectContaining({ author: "user", restoredFromId: first!.id }),
        ]);
        expect(
          (yield* Effect.result(
            Personal.restore({ entryId: empty!.id, expectedRevision: state.revision }, []),
          ))._tag,
        ).toBe("Failure");
        yield* Personal.restore({ entryId: empty!.id, expectedRevision: after.revision }, []);
        expect((yield* Rules.readConfig()).sharedRules).toBe("");
        yield* Personal.restore(
          { entryId: baseline!.id, expectedRevision: (yield* Personal.getState()).revision },
          [],
        );
        expect((yield* Rules.readConfig()).sharedRules).toBe(initial.sharedRules);
      }),
    ),
);

it.effect("retries an interrupted direct update that removed an existing line", () =>
  preview(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const blocked = (yield* Rules.resolvePaths).target("codex");
      yield* fs.makeDirectory(blocked, { recursive: true });
      const update = Personal.update(
        { remove: ["Use short paragraphs."], add: ["Reads weekly."] },
        { author: "agent", source: "thread", threadId: "t" },
        providers,
      );
      expect((yield* Effect.result(update))._tag).toBe("Failure");
      expect((yield* Personal.getState()).log).toHaveLength(2);
      yield* fs.remove(blocked);
      expect((yield* update).status).toBe("saved");
      expect((yield* Personal.getState()).log).toHaveLength(2);
      expect(yield* fs.readFileString(blocked)).toContain("Reads weekly.");
    }),
  ),
);

it.effect("expires the oldest personal snapshot when the 501st summary is committed", () =>
  preview(
    Effect.gen(function* () {
      const dir = (yield* Rules.resolvePaths).dir,
        fs = yield* FileSystem.FileSystem,
        path = yield* Path.Path;
      const entries = Array.from({ length: 500 }, (_, i) => ({
        id: String(i).padStart(36, "0"),
        at: "2026-01-01",
        author: "user",
        source: "",
        snapshot: true,
        added: [],
        removed: [],
      }));
      yield* Versions.atomic(
        path.join(dir, "personal-memory.jsonl"),
        entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n",
      );
      const expired = path.join(dir, "personal-memory-history", entries[0]!.id + ".md");
      yield* Versions.atomic(expired, "Old");
      yield* Personal.update(
        { add: ["New"] },
        { author: "agent", source: "example", threadId: "example" },
        [],
      );
      const state = yield* Personal.getState({ limit: 500 });
      expect(state.log).toHaveLength(500);
      expect(state.log.some((entry) => entry.id === entries[0]!.id)).toBe(false);
      expect(yield* fs.exists(expired)).toBe(false);
      expect(
        (yield* Effect.result(
          Personal.restore({ entryId: entries[0]!.id, expectedRevision: state.revision }, []),
        ))._tag,
      ).toBe("Failure");
    }),
  ),
);

it.effect(
  "recognizes legacy append receipts and bounds a historical diff without losing counts",
  () =>
    preview(
      Effect.gen(function* () {
        const { dir } = yield* Rules.resolvePaths,
          path = yield* Path.Path;
        const older = "1000000000000-00000000-0000-4000-8000-000000000001";
        const newer = "1000000000001-00000000-0000-4000-8000-000000000002";
        const save = (id: string, rules: string, append?: { threadId: string; text: string }) =>
          Versions.atomic(
            path.join(dir, "lead-history", id + ".json"),
            JSON.stringify({ at: "2026-01-01", leadRules: rules, members: [], append }),
          );
        yield* save(older, "A", { threadId: "old-thread", text: "B" });
        yield* save(newer, "A\nB");
        const cfg = {
          ...initial,
          leadRules: Array.from({ length: 80 }, (_, i) => String(i) + "x".repeat(200)).join("\n"),
        };
        const history = yield* Versions.history(dir, cfg, { includeChanges: true });
        expect(history.entries![1]).toMatchObject({
          kind: "append",
          threadId: "old-thread",
          restoreVersionId: newer,
        });
        const entry = history.entries![0]!;
        expect(entry.kind).toBe("unknown");
        expect(entry.addedCount).toBe(80);
        expect(entry.added.length).toBeLessThanOrEqual(50);
        expect(entry.added.join("").length).toBeLessThanOrEqual(4000);
      }),
    ),
);

it.effect("offers the pre-save rules as a restorable entry immediately after the first edit", () =>
  preview(
    Effect.gen(function* () {
      const root = (yield* Rules.resolvePaths).dir;
      expect((yield* Versions.history(root, initial, { includeChanges: true })).entries).toEqual(
        [],
      );
      yield* Personal.saveUserConfig(
        { patch: { leadRules: "B" }, expectedVersion: (yield* Rules.getState([])).configVersion },
        [],
      );
      const history = yield* Versions.history(root, yield* Rules.readConfig(), {
        includeChanges: true,
      });
      const [backup] = history.versions;
      expect(history.entries).toEqual([
        expect.objectContaining({ id: backup!.id, restoreVersionId: null }),
        expect.objectContaining({
          kind: "unknown",
          isBaseline: true,
          at: backup!.at,
          restoreVersionId: backup!.id,
          added: [],
          removed: [],
          addedCount: 0,
          removedCount: 0,
          membersChanged: false,
        }),
      ]);
      const baseline = history.entries!.at(-1)!;
      expect(baseline.id).not.toBe(backup!.id);
      yield* Guide.restore(
        { versionId: baseline.restoreVersionId!, expectedVersion: history.version },
        [],
      );
      expect((yield* Rules.readConfig()).leadRules).toBe(initial.leadRules);
    }),
  ),
);

it.effect(
  "compares adjacent rule snapshots and restores the selected team and rules while keeping the legacy receipt",
  () =>
    preview(
      Effect.gen(function* () {
        const root = (yield* Rules.resolvePaths).dir;
        const member = {
          id: "r",
          name: "Reviewer",
          providerInstanceId: "codex",
          model: "m",
          effort: "high",
          note: "",
        };
        const save = (leadRules: string) =>
          Effect.gen(function* () {
            yield* Personal.saveUserConfig(
              { patch: { leadRules }, expectedVersion: (yield* Rules.getState([])).configVersion },
              [],
            );
          });
        yield* save("B");
        yield* Guide.append("conversation", { text: "C" }, []);
        yield* Guide.read("conversation");
        const proposed = yield* Guide.propose("conversation", {
          leadRules: "B\nC",
          members: [member],
        });
        yield* Guide.confirm("conversation", proposed.draftId, []);
        const cfg = yield* Rules.readConfig();
        const history = yield* Versions.history(root, cfg, { includeChanges: true });
        const [team, append, manual] = history.entries!;
        expect(team).toMatchObject({
          kind: "confirmedDraft",
          threadId: "conversation",
          restoreVersionId: null,
          addedCount: 0,
          removedCount: 0,
          membersChanged: true,
        });
        expect(append).toMatchObject({
          kind: "append",
          threadId: "conversation",
          added: ["C"],
          restoreVersionId: team!.id,
        });
        expect(manual).toMatchObject({
          kind: "manual",
          added: ["B"],
          removed: ["A"],
          restoreVersionId: append!.id,
        });
        const legacy = yield* Versions.history(root, cfg);
        expect(legacy.entries).toBeUndefined();
        expect(legacy.versions[1]!.append).toEqual({ threadId: "conversation", text: "C" });
        const preview = (yield* Versions.history(root, cfg, {
          previewVersionId: manual!.restoreVersionId!,
        })).restorePreview;
        expect(preview?.removed).toEqual(["C"]);
        expect(preview?.memberChanges.removed[0]).toContain("Reviewer");
        yield* Guide.restore(
          { versionId: manual!.restoreVersionId!, expectedVersion: history.version },
          [],
        );
        expect(yield* Rules.readConfig()).toMatchObject({ leadRules: "B", members: [] });
        expect(
          (yield* Versions.history(root, yield* Rules.readConfig(), { includeChanges: true }))
            .entries![0]!.kind,
        ).toBe("restore");
        for (let i = 0; i < 22; i++) yield* save("Revision " + i);
        const retained = yield* Versions.history(root, yield* Rules.readConfig(), {
          includeChanges: true,
        });
        expect(retained.versions).toHaveLength(20);
        expect(retained.entries).toHaveLength(21);
        expect(retained.entries!.at(-2)?.removed).toEqual(["Revision 1"]);
        expect(retained.entries!.at(-1)).toMatchObject({
          isBaseline: true,
          restoreVersionId: retained.versions.at(-1)!.id,
        });
        const oldest = {
          versionId: retained.entries!.at(-1)!.restoreVersionId!,
          expectedVersion: retained.version,
        };
        const fs = yield* FileSystem.FileSystem;
        const blocked = (yield* Rules.resolvePaths).target("codex");
        yield* fs.makeDirectory(blocked, { recursive: true });
        expect((yield* Guide.restore(oldest, providers)).pendingFiles).toEqual([blocked]);
        yield* fs.remove(blocked);
        expect((yield* Guide.restore(oldest, providers)).pendingFiles).toEqual([]);
        expect((yield* Rules.readConfig()).leadRules).toBe("Revision 1");
      }),
    ),
);

it.effect(
  "uses the same additive tidy for a user run and a due daily run, keeps generation, and detects an intervening edit",
  () =>
    preview(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* ensureVibeBossSchema();
        yield* sql`CREATE TABLE orchestration_v2_projection_messages (thread_id TEXT, created_at TEXT, payload_json TEXT, role TEXT)`;
        yield* sql`CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT, title TEXT, deleted_at TEXT, payload_json TEXT)`;
        const addMessage = (id: string, text: string) =>
          Effect.gen(function* () {
            yield* sql`INSERT INTO orchestration_v2_projection_threads VALUES (${id},'Example',NULL,'{}')`;
            yield* sql`INSERT INTO orchestration_v2_projection_messages VALUES (${id},${id},${JSON.stringify({ createdBy: "user", text })},'user')`;
          });
        const run = (
          mode: "generate" | "tidy",
          trigger: "user" | "daily",
          answers: string[],
          edit = false,
        ) =>
          Effect.gen(function* () {
            const observed = yield* Deferred.make<Fiber.Fiber<unknown, unknown>>();
            const merging = yield* Deferred.make<void>(),
              resume = yield* Deferred.make<void>();
            const prompts: string[] = [];
            yield* Personal.start(mode, trigger, {
              sql,
              providers: Effect.withFiber((fiber) => Deferred.succeed(observed, fiber)).pipe(
                Effect.as(providers),
              ),
              modelLabel: "test",
              ask: (prompt) =>
                Effect.gen(function* () {
                  prompts.push(prompt);
                  yield* Effect.withFiber((fiber) => Deferred.succeed(observed, fiber));
                  if (edit && prompts.length === 2) {
                    yield* Deferred.succeed(merging, undefined);
                    yield* Deferred.await(resume);
                  }
                  return answers.shift() ?? "unexpected call";
                }),
            });
            if (edit) {
              yield* Deferred.await(merging);
              yield* Personal.saveUserConfig(
                {
                  patch: { sharedRules: "Manual edit" },
                  expectedVersion: (yield* Rules.getState([])).configVersion,
                },
                [],
              );
              yield* Deferred.succeed(resume, undefined);
            }
            yield* Fiber.await(yield* Deferred.await(observed));
            expect(answers).toEqual([]);
            return { state: yield* Personal.getState(), prompts };
          });
        const weekly = "I read weekly.";
        const items = JSON.stringify({ items: [{ line: weekly }] });
        const add = JSON.stringify({ add: [weekly] });
        yield* Rules.persistConfig({
          ...initial,
          memoryAutoTidy: true,
          memoryApi: { generatorId: ProviderInstanceId.make("test"), model: "test" },
          leadRules: initial.sharedRules!,
        });
        for (const id of ["1", "2", "3"]) yield* addMessage(id, weekly);
        expect(yield* Personal.tidyDue(sql)).toBe(true);
        const daily = yield* run("tidy", "daily", [items, add]);
        expect(daily.state.log[0]?.author).toBe("tidy");
        expect((yield* Rules.readConfig()).sharedRules).toBe(
          initial.sharedRules + "- I read weekly.\n",
        );
        yield* addMessage("4", "I now read daily, not weekly.");
        const newer = JSON.stringify({ items: [{ line: "I read daily." }] });
        const correct = JSON.stringify({
          correct: [{ old: "- I read weekly.", replacement: "I read daily." }],
        });
        const manual = yield* run("tidy", "user", [newer, correct]);
        expect(manual.prompts[0]).not.toContain("I read weekly.");
        expect((yield* Rules.readConfig()).sharedRules).toBe(
          initial.sharedRules + "- I read weekly.\n",
        );
        expect(manual.state.log).toEqual(daily.state.log);
        yield* addMessage("5", "Handle the task.");
        const noFacts = yield* run("tidy", "user", ['{"items":[]}']);
        expect(noFacts.state.log).toEqual(manual.state.log);
        yield* addMessage("6", weekly);
        const conflict = yield* run("tidy", "user", [items, add], true);
        expect(conflict.state.lastError).toContain("已更新");
        expect((yield* Rules.readConfig()).sharedRules).toBe("Manual edit");
        const fs = yield* FileSystem.FileSystem;
        const blocked = (yield* Rules.resolvePaths).target("codex");
        yield* fs.remove(blocked);
        yield* fs.makeDirectory(blocked);
        const generated = yield* run("generate", "user", [
          items,
          "# Profile\n- Manual edit\n- A generated fact\n",
        ]);
        expect(generated.state.lastError).toBeTruthy();
        yield* fs.remove(blocked);
        const retry = yield* run("generate", "user", []);
        expect(retry.state.lastError).toBeNull();
        expect(retry.state.log).toEqual(generated.state.log);
        expect(retry.prompts).toEqual([]);
        expect(generated.state.log[0]).toMatchObject({ author: "generate", canRestore: true });
        expect(
          yield* History.body((yield* Rules.resolvePaths).dir, generated.state.log[0]!.id),
        ).toContain("A generated fact");
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
    ),
);
