import { superAgentThreadId } from "@t3tools/contracts/vibebossSuperAgent";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, NodeId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import * as Config from "../config.ts";
import * as Invocation from "../mcp/McpInvocationContext.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as ToolAccess from "../mcp/McpToolAccess.ts";
import * as Exposure from "../mcp/McpToolExposure.ts";
import { advertisedJsonSchema } from "../mcp/advertisedJsonSchema.ts";
import * as ToolHandlers from "../mcp/toolkits/taste/handlers.ts";
import { TasteToolkit } from "../mcp/toolkits/taste/tools.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as Threads from "../orchestration-v2/ThreadManagementService.ts";
import * as Projects from "../project/ProjectService.ts";
import * as Providers from "../provider/ProviderRegistry.ts";
import * as Settings from "../serverSettings.ts";
import * as Guide from "./RulesGuide.ts";
import * as Versions from "./RulesVersions.ts";
import { delivery } from "./TasteDelivery.ts";
import * as Links from "./TasteLinks.ts";
import * as Recall from "./TasteRecall.ts";
import * as Store from "./TasteStore.ts";
import * as Rules from "./VibeBoss.ts";
import * as Proposals from "./VibeBossMemoryProposals.ts";
import { appendMarkdown } from "./VibeBossProposalFile.ts";
import * as Adapters from "./VibeBossProposalTools.ts";
import { ensureVibeBossSchema, hasPendingVibeBossSchema } from "./VibeBossSchema.ts";
const origin = {
  threadId: ThreadId.make("main"),
  projectId: ProjectId.make("project"),
  title: "Review",
  runId: RunId.make("run"),
  nodeId: NodeId.make("root"),
};
it("inserts only new bytes at the section end and preserves CRLF and numbering", () => {
  expect(appendMarkdown("# Rules\r\n## One\r\n7. first\r\n## Two\r\n", "next", "One")).toBe(
    "# Rules\r\n## One\r\n7. first\r\n8. next\r\n## Two\r\n",
  );
  expect(() => appendMarkdown("## A\n## A\n", "text", "A")).toThrow("不唯一");
});
interface Fixture {
  root: string;
  file: string;
  original: string;
  receipts: string[];
}
const fixture = <A, E, R>(test: (fixture: Fixture) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem,
      path = yield* Path.Path;
    const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
    const file = path.join(root, "rules.md"),
      original = "## One\n1. first\n## Two\n";
    const config = yield* Config.ServerConfig.pipe(Effect.provide(Config.layerTest(root, root)));
    const receipts: string[] = [];
    yield* Effect.gen(function* () {
      yield* ensureVibeBossSchema();
      expect(yield* hasPendingVibeBossSchema()).toBe(false);
      yield* ensureVibeBossSchema();
      yield* fs.writeFileString(file, original);
      const cfg = {
        version: 2,
        leadRules: "",
        sharedRules: "",
        members: [],
        perAgent: {},
        lead: { providerInstanceId: "codex", note: "" },
        memoryProposalFiles: [{ path: file, projectId: origin.projectId, label: "Review" }],
      };
      yield* Versions.atomic((yield* Rules.resolvePaths).configPath, JSON.stringify(cfg));
      return yield* test({ root, file, original, receipts });
    }).pipe(
      Effect.provideService(Config.ServerConfig, {
        ...config,
        stateDir: root,
        devUrl: new URL("http://localhost"),
      }),
      Effect.provide(
        Layer.mergeAll(
          NodeSqliteClient.layer({ filename: path.join(root, "state.db") }),
          Layer.mock(Providers.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
          Layer.mock(Settings.ServerSettingsService)({
            getSettings: Effect.succeed({ ...DEFAULT_SERVER_SETTINGS, tasteMemoryEnabled: true }),
          }),
          Layer.mock(Projects.ProjectService)({
            getById: () => Effect.succeedSome({ workspaceRoot: root } as never),
          }),
          Layer.mock(Orchestrator.OrchestratorV2)({
            getThreadShell: (id) =>
              Effect.succeed({ ...liveThreadShell(id), projectId: origin.projectId }),
            dispatch: (command) => {
              if (command.type === "message.dispatch") receipts.push(command.messageId);
              return Effect.succeed({} as never);
            },
          }),
        ),
      ),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));
it.effect("only the latest whole rules draft can be accepted, even from an old open card", () =>
  fixture(() =>
    Effect.gen(function* () {
      const revision = (yield* Rules.readDraftRevisions).rules;
      const draft = { kind: "rule_draft" as const, revision, members: [], leadRules: "First" };
      const old = yield* Proposals.create(origin, [draft]);
      const other = yield* Proposals.create({ ...origin, threadId: ThreadId.make("other") }, [
        draft,
      ]);
      const restore = yield* Proposals.create(origin, [{ ...draft, restoreId: "snapshot" }]);
      const unrelated = yield* Proposals.create(origin, [
        { kind: "personal", text: "Answer in Chinese" },
        { kind: "lead_rules", mode: "append", text: "Ask before publishing" },
      ]);
      const latest = yield* Proposals.create(origin, [{ ...draft, leadRules: "Second" }]);
      const stale = yield* Proposals.mutate(
        {
          threadId: origin.threadId,
          proposalId: old.proposalId,
          itemId: old.items[0]!.itemId,
          expectedItemRevision: 0,
          clientRequestId: "old-open-card",
        },
        "accept",
        [],
      );
      expect(stale.results[0]?.ok).toBe(false);
      expect(stale.proposal.items[0]?.allowedActions).toEqual([]);
      expect((yield* Rules.readConfig()).leadRules).toBe("");
      const cards = yield* Proposals.listForThread(origin.threadId);
      expect(cards).toEqual(expect.arrayContaining([restore, unrelated, latest]));
      expect(cards).toHaveLength(3);
      expect(
        cards.flatMap((card) => card.items.filter((item) => item.state === "pending")),
      ).toHaveLength(4);
      expect(yield* Proposals.listForThread(other.threadId)).toEqual([other]);
    }),
  ),
);
const editor = {
  id: "editor",
  name: "Editor",
  providerInstanceId: "codex",
  model: "m",
  effort: "high",
  note: "Review",
};
const team = { members: [editor], leadRules: "" };
const text = { members: [], leadRules: "Revised" };
const both = { ...text, members: [editor] };
it.effect.each([
  { name: "members then text", first: team, second: text, remaining: 2 },
  { name: "text then members", first: text, second: team, remaining: 2 },
  { name: "both then text", first: both, second: text, remaining: 2 },
  { name: "both then members", first: both, second: team, remaining: 2 },
  { name: "members then both", first: team, second: both, remaining: 1 },
  { name: "both then both", first: both, second: { ...both, leadRules: "New" }, remaining: 1 },
] as const)(
  "matches changed rule fields on creation and upgrade: $name",
  ({ first, second, remaining }) =>
    fixture(() =>
      Effect.gen(function* () {
        const db = yield* SqlClient.SqlClient;
        const base = {
          kind: "rule_draft" as const,
          revision: (yield* Rules.readDraftRevisions).rules,
        };
        const old = yield* Proposals.create(origin, [{ ...base, ...first }]);
        const [original] = yield* db<{
          body: string;
        }>`SELECT body FROM vibeboss_memory_proposals WHERE id=${old.proposalId}`;
        const latest = yield* Proposals.create(origin, [{ ...base, ...second }]);
        const count = () =>
          db<{ n: number }>`SELECT SUM(pending) n FROM vibeboss_memory_proposals`.pipe(
            Effect.map((rows) => rows[0]!.n),
          );
        const immediate = yield* count();
        yield* Proposals.recover();
        yield* db`UPDATE vibeboss_memory_proposals SET body=${original!.body}, pending=1, revision=0 WHERE id=${old.proposalId}`;
        yield* db`UPDATE vibeboss_memory_proposals SET body=json_remove(body, '$.targets[0].ruleChanges')`;
        yield* Effect.scoped(Proposals.start());
        expect({ immediate, startup: yield* count() }).toEqual({
          immediate: remaining,
          startup: remaining,
        });
        const pending = (yield* Proposals.listForThread(origin.threadId)).map(
          (card) => card.proposalId,
        );
        expect(pending).toContain(latest.proposalId);
        expect(pending.includes(old.proposalId)).toBe(remaining === 2);
      }),
    ),
);
it.effect(
  "on upgrade an already saved later draft retires the old pending one and keeps undo",
  () =>
    fixture(({ receipts }) =>
      Effect.gen(function* () {
        const db = yield* SqlClient.SqlClient;
        const revision = (yield* Rules.readDraftRevisions).rules;
        const draft = { kind: "rule_draft" as const, revision, members: [], leadRules: "First" };
        const first = yield* Proposals.create(origin, [draft]);
        const [legacy] = yield* db<{
          body: string;
        }>`SELECT body FROM vibeboss_memory_proposals WHERE id=${first.proposalId}`;
        const second = yield* Proposals.create(origin, [{ ...draft, leadRules: "Second" }]);
        const ref = {
          threadId: origin.threadId,
          proposalId: second.proposalId,
          itemId: second.items[0]!.itemId,
        };
        yield* Proposals.mutate(
          { ...ref, expectedItemRevision: 0, clientRequestId: "save" },
          "accept",
          [],
        );
        yield* Proposals.recover();
        // Recreate the old on-disk state, including a later edit time on the older draft.
        yield* db`UPDATE vibeboss_memory_proposals SET body=json_set(${legacy!.body}, '$.updatedAt', 99999999), pending=1, revision=0 WHERE id=${first.proposalId}`;
        yield* db`UPDATE vibeboss_memory_proposals SET body=json_remove(body, '$.targets[0].ruleChanges')`;
        yield* Effect.scoped(Proposals.start());
        yield* Effect.scoped(Proposals.start());
        yield* Proposals.recover();
        expect(yield* db`SELECT SUM(pending) AS count FROM vibeboss_memory_proposals`).toEqual([
          { count: 0 },
        ]);
        expect((yield* Rules.readConfig()).leadRules).toBe("Second");
        expect(receipts).toHaveLength(1);
        expect(
          (yield* Proposals.listForThread(origin.threadId)).map((card) => card.proposalId),
        ).toEqual([second.proposalId]);
        const undo = yield* Proposals.mutate(
          { ...ref, expectedItemRevision: 1, clientRequestId: "undo" },
          "undo",
          [],
        );
        expect(undo.results[0]?.ok).toBe(true);
        expect((yield* Rules.readConfig()).leadRules).toBe("");
      }),
    ),
);
it.effect("serializes two clients and undoes stacked file writes in order", () =>
  fixture(({ root, file, original, receipts }) =>
    Effect.gen(function* () {
      const db = yield* SqlClient.SqlClient,
        fs = yield* FileSystem.FileSystem,
        path = yield* Path.Path;
      const op = { kind: "file" as const, path: file, text: "second", section: "One" };
      expect(
        (yield* Effect.result(
          Proposals.create(origin, [{ ...op, path: path.join(root, "sibling.md") }]),
        ))._tag,
      ).toBe("Failure");
      expect(
        (yield* Effect.result(
          Proposals.create({ ...origin, projectId: ProjectId.make("other") }, [op]),
        ))._tag,
      ).toBe("Failure");
      const card = yield* Proposals.create(origin, [op, { ...op, section: "Two" }], {
        clientRequestId: "create",
      });
      const ref = { threadId: origin.threadId, proposalId: card.proposalId };
      const all = { ...ref, expectedProposalRevision: 0, clientRequestId: "save" };
      expect((yield* Effect.result(Proposals.mutate(all, "accept", [])))._tag).toBe("Failure");
      expect(yield* fs.readFileString(file)).toBe(original);
      const scopes = ["filesystem:write", "filesystem:read"] as const;
      const one = { ...ref, itemId: card.items[0]!.itemId };
      expect(yield* Effect.flip(Proposals.preview(one, ["filesystem:write"]))).toMatchObject({
        detail: expect.stringContaining("文件权限"),
      });
      expect((yield* Proposals.preview(one, scopes)).changes.after).toContain("2. second");
      const [a, b] = yield* Effect.all(
        [Proposals.mutate(all, "accept", scopes), Proposals.mutate(all, "accept", scopes)],
        { concurrency: 2 },
      );
      expect(a).toEqual(b);
      expect(yield* fs.readFileString(file)).toBe("## One\n1. first\n2. second\n## Two\nsecond\n");
      const blocked = yield* Proposals.mutate(
        { ...one, expectedItemRevision: 1, clientRequestId: "wrong-order" },
        "undo",
        scopes,
      );
      expect(blocked.results[0]?.ok).toBe(false);
      const two = { ...ref, itemId: card.items[1]!.itemId };
      yield* Proposals.mutate(
        { ...two, expectedItemRevision: 1, clientRequestId: "undo2" },
        "undo",
        scopes,
      );
      yield* Proposals.mutate(
        { ...one, expectedItemRevision: 2, clientRequestId: "undo1" },
        "undo",
        scopes,
      );
      expect(yield* fs.readFileString(file)).toBe(original);
      const latest = (yield* Proposals.listForThread(origin.threadId))[0]!;
      yield* Proposals.mutate(
        { ...all, expectedProposalRevision: latest.revision, clientRequestId: "again" },
        "accept",
        scopes,
      );
      yield* Proposals.recover();
      yield* Proposals.recover();
      expect(new Set(receipts).size).toBe(4);
      expect((yield* db`SELECT id FROM vibeboss_memory_outbox`).length).toBe(0);
    }),
  ),
);
it.effect("restores initial empty personal memory, rules, pitfall IDs and project files", () =>
  fixture(({ root }) =>
    Effect.gen(function* () {
      const db = yield* SqlClient.SqlClient,
        fs = yield* FileSystem.FileSystem,
        path = yield* Path.Path;
      const scopes = ["filesystem:write", "filesystem:read"] as const;
      const roundTrip = Effect.fn(function* (
        operation: import("./VibeBossProposalTargets.ts").Operation,
      ) {
        const proposal = yield* Proposals.create(origin, [operation]);
        const ref = {
          threadId: origin.threadId,
          proposalId: proposal.proposalId,
          itemId: proposal.items[0]!.itemId,
        };
        const saved = yield* Proposals.mutate(
          { ...ref, expectedItemRevision: 0, clientRequestId: "save" },
          "accept",
          scopes,
        );
        expect(saved.results).toEqual([{ itemId: ref.itemId, ok: true }]);
        return {
          row: saved.proposal.items[0]!,
          undo: Proposals.mutate(
            { ...ref, expectedItemRevision: 1, clientRequestId: "undo" },
            "undo",
            scopes,
          ).pipe(
            Effect.tap((result) => Effect.sync(() => expect(result.results[0]?.ok).toBe(true))),
          ),
        };
      });
      const personal = yield* roundTrip({ kind: "personal", text: "A personal fact" });
      expect((yield* Rules.readConfig()).sharedRules).toContain("A personal fact");
      yield* personal.undo;
      expect((yield* Rules.readConfig()).sharedRules).toBe("");
      const rules = yield* roundTrip({
        kind: "lead_rules",
        mode: "append",
        text: "Ask before publishing.",
      });
      const replaced = yield* roundTrip({
        kind: "lead_rules",
        mode: "replace",
        before: "publishing",
        after: "shipping",
      });
      yield* replaced.undo;
      expect((yield* Rules.readConfig()).leadRules).toContain("publishing");
      expect(rules.row.viewTarget).toBeDefined();
      const fields = {
        title: "Buttons",
        scene: "uiCopy" as const,
        avoid: "Submit",
        want: "Save",
        recallWhen: "Button labels",
      };
      const pit = yield* roundTrip({ kind: "pitfall", ...fields });
      const entryId = pit.row.viewTarget!.id;
      expect((yield* Store.get(db, entryId))?.editedByUser).toBe(true);
      const edit = yield* roundTrip({
        kind: "pitfall_change",
        change: {
          kind: "update",
          id: entryId,
          expectedVersion: 1,
          fields: { ...fields, title: "Actions" },
        },
      });
      yield* edit.undo;
      expect(yield* Store.get(db, entryId)).toMatchObject({ title: "Buttons", version: 3 });
      const removed = yield* roundTrip({
        kind: "pitfall_change",
        change: { kind: "remove", id: entryId, expectedVersion: 3 },
      });
      expect(yield* Store.get(db, entryId)).toBeNull();
      yield* removed.undo;
      expect((yield* Store.get(db, entryId))?.id).toBe(entryId);
      yield* pit.undo;
      expect(yield* Store.get(db, entryId)).toBeNull();
      yield* fs.makeDirectory(path.join(root, ".vibeboss-memory"));
      const proj = yield* roundTrip({
        kind: "project_memory",
        path: "spec/notes.md",
        text: "# Notes\n介绍：更新前读\nA note",
      });
      const note = path.join(root, ".vibeboss-memory", "spec", "notes.md");
      expect(yield* fs.readFileString(note)).toBe("# Notes\n介绍：更新前读\nA note\n");
      yield* proj.undo;
      expect(yield* fs.exists(note)).toBe(false);
      const decisions = path.join(root, ".vibeboss-memory", "decisions.md");
      const original = "决定".repeat(11000);
      yield* fs.writeFileString(decisions, original);
      const decision = yield* roundTrip({
        kind: "project_memory",
        path: "decisions.md",
        text: "新决定",
      });
      expect(yield* fs.readFileString(decisions)).toBe(original + "\n新决定\n");
      yield* decision.undo;
      expect(yield* fs.readFileString(decisions)).toBe(original);
    }),
  ),
);
it.effect(
  "recovers an applied rule and its undo when a newer draft arrives before acknowledgement",
  () =>
    fixture(({ receipts }) =>
      Effect.gen(function* () {
        const db = yield* SqlClient.SqlClient;
        const propose = (leadRules: string) =>
          Rules.readDraftRevisions.pipe(
            Effect.flatMap(({ rules }) =>
              Proposals.create(origin, [
                { kind: "rule_draft", revision: rules, members: [], leadRules },
              ]),
            ),
          );
        const first = yield* propose("First");
        const ref = {
          threadId: origin.threadId,
          proposalId: first.proposalId,
          itemId: first.items[0]!.itemId,
        };
        const accept = { ...ref, expectedItemRevision: 0, clientRequestId: "accept" };
        yield* db`CREATE TRIGGER lose_ack BEFORE UPDATE ON vibeboss_memory_proposals BEGIN SELECT RAISE(FAIL,'simulated shutdown'); END`;
        expect((yield* Effect.result(Proposals.mutate(accept, "accept", [])))._tag).toBe("Failure");
        yield* db`DROP TRIGGER lose_ack`;
        expect((yield* Rules.readConfig()).leadRules).toBe("First");
        const second = yield* propose("Second");
        yield* Effect.scoped(Proposals.start());
        yield* Proposals.recover();
        const cards = yield* Proposals.listForThread(origin.threadId);
        expect(cards.find((card) => card.proposalId === first.proposalId)?.items[0]).toMatchObject({
          state: "saved",
          allowedActions: ["undo"],
        });
        expect(receipts).toHaveLength(1);
        expect(cards).toContainEqual(second);
        const undo = yield* Proposals.mutate(
          { ...ref, expectedItemRevision: 1, clientRequestId: "undo" },
          "undo",
          [],
        );
        expect(undo.results[0]?.ok).toBe(true);
        expect((yield* Rules.readConfig()).leadRules).toBe("");
      }),
    ),
);
it.effect(
  "recovers a committed file after losing the SQLite acknowledgement and sends three distinct receipts",
  () =>
    fixture(({ file, original, receipts }) =>
      Effect.gen(function* () {
        const db = yield* SqlClient.SqlClient,
          fs = yield* FileSystem.FileSystem;
        const card = yield* Proposals.create(origin, [
          { kind: "file", path: file, text: "Durable append" },
        ]);
        const ref = {
          threadId: origin.threadId,
          proposalId: card.proposalId,
          itemId: card.items[0]!.itemId,
        };
        const writtenAt = "2026-12-06T08:42:00.000Z";
        yield* TestClock.setTime(Date.parse(writtenAt));
        const action = { ...ref, expectedItemRevision: 0, clientRequestId: "first" };
        const scopes = ["filesystem:write"] as const;
        yield* db`CREATE TRIGGER lose_ack BEFORE UPDATE ON vibeboss_memory_proposals BEGIN SELECT RAISE(FAIL,'simulated shutdown'); END`;
        expect((yield* Effect.result(Proposals.mutate(action, "accept", scopes)))._tag).toBe(
          "Failure",
        );
        expect(yield* fs.readFileString(file)).toBe(original + "Durable append\n");
        yield* db`DROP TRIGGER lose_ack`;
        yield* TestClock.adjust("1 hour");
        yield* Proposals.recover();
        expect((yield* Proposals.mutate(action, "accept", scopes)).proposal.items[0]).toMatchObject(
          {
            state: "saved",
            savedAt: writtenAt,
            textTruncated: false,
          },
        );
        yield* Proposals.mutate(
          { ...ref, expectedItemRevision: 1, clientRequestId: "revert" },
          "undo",
          scopes,
        );
        yield* Proposals.mutate(
          { ...ref, expectedItemRevision: 2, clientRequestId: "second" },
          "accept",
          scopes,
        );
        yield* Proposals.recover();
        yield* Proposals.recover();
        expect(receipts.length).toBe(3);
        expect(new Set(receipts).size).toBe(3);
        expect(yield* fs.readFileString(file)).toBe(original + "Durable append\n");
      }),
    ),
);

it.effect(
  "checks all batch permissions before writing and reports a changed registration per item",
  () =>
    fixture(({ root, file, original }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem,
          path = yield* Path.Path;
        const cfg = yield* Rules.readConfig(),
          configPath = (yield* Rules.resolvePaths).configPath;
        const other = path.join(root, "other.md"),
          outside = path.join(root, "undeclared.md"),
          link = path.join(root, "link.md");
        yield* fs.writeFileString(other, "");
        yield* fs.writeFileString(outside, "private");
        yield* fs.symlink(outside, link);
        const allow = (names: readonly string[]) =>
          Versions.atomic(
            configPath,
            JSON.stringify({
              ...cfg,
              memoryProposalFiles: names.map((path) => ({ path, label: "Notes" })),
            }),
          );
        yield* allow([file, other, link, path.join(root, "notes.txt")]);
        for (const name of [link, outside, path.join(root, "notes.txt")])
          expect(
            (yield* Effect.result(
              Proposals.create(origin, [{ kind: "file", path: name, text: "x" }]),
            ))._tag,
          ).toBe("Failure");
        const card = yield* Proposals.create(origin, [
          { kind: "personal", text: "fact" },
          { kind: "file", path: other, text: "revoked" },
          { kind: "file", path: file, text: "keep" },
        ]);
        yield* allow([file]);
        const denied = {
          threadId: origin.threadId,
          proposalId: card.proposalId,
          clientRequestId: "batch",
          expectedProposalRevision: 0,
        };
        expect((yield* Effect.result(Proposals.mutate(denied, "accept", [])))._tag).toBe("Failure");
        expect((yield* Rules.readConfig()).sharedRules).toBe("");
        const partial = yield* Proposals.mutate(denied, "accept", ["filesystem:write"]);
        expect(partial.results.map((x) => x.ok)).toEqual([true, false, true]);
        expect(partial.proposal.items.map((x) => x.state)).toEqual(["saved", "pending", "saved"]);
        const row = partial.proposal.items[1]!,
          ref = { threadId: origin.threadId, proposalId: card.proposalId, itemId: row.itemId };
        expect((yield* Effect.result(Proposals.preview(ref, ["filesystem:read"])))._tag).toBe(
          "Failure",
        );
        yield* Proposals.mutate(
          { ...ref, expectedItemRevision: row.revision, clientRequestId: "decline" },
          "decline",
          ["filesystem:write"],
        );
        expect(yield* fs.readFileString(other)).toBe("");
        expect(yield* fs.readFileString(file)).toBe(original + "keep\n");
      }),
    ),
);

it.effect(
  "automatic changes restore the original entry and personal history without starting a confirmation turn",
  () =>
    fixture(({ receipts }) =>
      Effect.gen(function* () {
        const db = yield* SqlClient.SqlClient;
        const card = yield* Proposals.automaticPersonal(origin, {
          kind: "personal_edit",
          mode: "auto",
          edit: { add: ["Likes birds"] },
        });
        const ref = {
          threadId: origin.threadId,
          proposalId: card.proposalId,
          itemId: card.items[0]!.itemId,
        };
        expect(card.items[0]?.state).toBe("saved");
        const undo = yield* Proposals.mutate(
          { ...ref, expectedItemRevision: 1, clientRequestId: "undo" },
          "undo",
          [],
        );
        expect(undo.proposal.items[0]?.state).toBe("undone");
        const redo = yield* Proposals.mutate(
          { ...ref, expectedItemRevision: 2, clientRequestId: "redo" },
          "redo",
          [],
        );
        expect(redo.proposal.items[0]?.state).toBe("saved");
        expect((yield* Rules.readConfig()).sharedRules).toContain("Likes birds");
        const fields = {
          scene: "code" as const,
          title: "Types",
          avoid: "Unclear types",
          want: "Clear types",
          recallWhen: "Review",
        };
        const id = yield* Proposals.automaticPitfall(origin, { kind: "add", fields }, "message");
        expect(yield* Proposals.automaticPitfall(origin, { kind: "add", fields }, "message")).toBe(
          id,
        );
        const cards = yield* Proposals.listForThread(origin.threadId);
        const pit = cards.find((c) => c.items[0]?.viewTarget?.id === id)!;
        const pitRef = {
          threadId: origin.threadId,
          proposalId: pit.proposalId,
          itemId: pit.items[0]!.itemId,
        };
        yield* Proposals.mutate(
          { ...pitRef, expectedItemRevision: 0, clientRequestId: "undo" },
          "undo",
          [],
        );
        expect(yield* Store.get(db, id)).toBeNull();
        yield* Proposals.mutate(
          { ...pitRef, expectedItemRevision: 1, clientRequestId: "redo" },
          "redo",
          [],
        );
        expect((yield* Store.get(db, id))?.id).toBe(id);
        yield* Proposals.recover();
        expect(receipts).toHaveLength(0);
      }),
    ),
);
function callerLayer(
  provider: string,
  role: "main" | "native" | "delegated" | "linked" | "external",
  id = origin.threadId,
) {
  const instance = ProviderInstanceId.make(provider);
  const scope: Invocation.McpInvocationScope = {
    environmentId: EnvironmentId.make("local"),
    issuedAt: 0,
    capabilities: new Set(["orchestration"]),
    requestNamespace: "test",
    thread:
      role === "external"
        ? undefined
        : {
            threadId: id,
            providerInstanceId: instance,
            providerSessionId: "test",
            subagent: role === "native",
          },
    client:
      role === "external"
        ? { sessionId: "external", label: "external", access: "full-access" }
        : undefined,
  };
  const shell = {
    ...liveThreadShell(id),
    providerInstanceId: instance,
    projectId: origin.projectId,
    ...(role === "linked"
      ? {
          delegatedFrom: {
            environmentId: EnvironmentId.make("remote"),
            threadId: origin.threadId,
            title: "parent",
          },
        }
      : {}),
    ...(role === "delegated"
      ? {
          lineage: {
            rootThreadId: origin.threadId,
            parentThreadId: origin.threadId,
            relationshipToParent: "subagent" as const,
          },
        }
      : {}),
  };
  return Layer.merge(
    Layer.succeed(Invocation.McpInvocationContext, scope),
    Layer.mock(Threads.ThreadManagementService)({
      getThreadShell: () => Effect.succeed(shell),
      getThreadRecords: () =>
        Effect.succeed({
          runs: [
            {
              status: "running",
              id: origin.runId,
              ordinal: 1,
              rootNodeId: origin.nodeId,
              providerInstanceId: instance,
            },
          ],
        } as never),
    }),
  );
}
it.effect(
  "lets Super Agent save personal facts but refuses lead edits and ordinary project proposals",
  () =>
    fixture(({ root }) =>
      Effect.gen(function* () {
        const deps = callerLayer("other", "main", superAgentThreadId);
        expect(
          yield* Adapters.personal({ add: ["Likes blue"] }).pipe(Effect.provide(deps)),
        ).toMatchObject({ status: "saved" });
        expect((yield* Rules.readConfig()).sharedRules).toContain("Likes blue");
        const refusal = yield* Adapters.propose({
          items: [{ kind: "lead_rules", mode: "append", text: "Change" }],
        }).pipe(Effect.provide(callerLayer("codex", "main", superAgentThreadId)), Effect.flip);
        expect(refusal).toBeDefined();
        yield* (yield* FileSystem.FileSystem).makeDirectory(
          (yield* Path.Path).join(root, ".vibeboss-memory"),
        );
        const project = yield* Adapters.propose({
          items: [{ kind: "project_memory", path: "decisions.md", text: "One" }],
        }).pipe(Effect.provide(deps), Effect.flip);
        expect(project).toMatchObject({ detail: expect.stringContaining("project_memory_write") });
      }),
    ),
);
it.effect(
  "offers the complete deferred tool schema and admits only eligible main callers for the entire proposal",
  () =>
    fixture(() =>
      Effect.gen(function* () {
        const toolkit = yield* TasteToolkit.pipe(
          Effect.provide(ToolAccess.HandlersLayer.layer(ToolHandlers.layer)),
        );
        const tool = TasteToolkit.tools.memory_propose;
        const schema = advertisedJsonSchema(tool);
        const discovered = yield* Exposure.make(
          Effect.succeed([
            { name: "memory_propose", description: tool.description ?? "", inputSchema: schema },
          ]),
          () => Effect.void,
        ).search("test", "memory_propose", { mode: "deferred-proxy" });
        expect(discovered.tools[0]?.inputSchema).toEqual(schema);
        const call = Effect.fn(function* (
          provider: string,
          role: "main" | "native" | "delegated" | "linked" | "external",
          rule = false,
        ) {
          const deps = callerLayer(provider, role);
          const result = yield* toolkit
            .handle("memory_propose", {
              items: [
                { kind: "personal", text: "A fact" },
                ...(rule
                  ? [{ kind: "lead_rules" as const, mode: "append" as const, text: "A rule" }]
                  : []),
              ],
            })
            .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(deps));
          return result.at(-1)?.result;
        });
        for (const provider of ["codex", "claudeAgent", "antigravity", "acpRegistry_doubao"])
          expect(yield* call(provider, "main")).toMatchObject({ status: "pending" });
        const before = yield* Proposals.listForThread(origin.threadId);
        for (const role of ["native", "delegated", "linked"] as const)
          expect(yield* call("codex", role)).toMatchObject({ code: "invalid_request" });
        expect(yield* call("codex", "external")).toMatchObject({
          code: "thread_credential_required",
        });
        expect(yield* call("other", "main", true)).toMatchObject({ code: "invalid_request" });
        expect((yield* Proposals.listForThread(origin.threadId)).length).toBe(before.length);
        expect((yield* Rules.readConfig()).sharedRules).toBe("");
      }),
    ),
);

it.effect(
  "stages complete member changes and historical restores even in automatic rules mode",
  () =>
    fixture(() =>
      Effect.gen(function* () {
        const cfg = yield* Rules.readConfig(),
          id = origin.threadId;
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
        yield* Rules.persistConfig({
          ...cfg,
          leadRules: "Old rules",
          leadRulesWriteMode: "auto",
          members: team,
        });
        yield* Guide.read(id);
        const proposal = yield* Adapters.rule({ leadRules: "New rules", members: [] }).pipe(
          Effect.provide(callerLayer("codex", "main")),
        );
        const accept = Effect.fn(function* (p: typeof proposal) {
          expect(p.items).toHaveLength(1);
          const ref = { threadId: id, proposalId: p.proposalId, itemId: p.items[0]!.itemId };
          const detail = yield* Proposals.preview(ref, []);
          const result = yield* Proposals.mutate(
            { ...ref, expectedItemRevision: 0, clientRequestId: "accept" },
            "accept",
            [],
          );
          expect(result.results[0]?.ok).toBe(true);
          return detail;
        });
        expect((yield* Rules.readConfig()).members).toEqual(team);
        expect((yield* accept(proposal)).memberChanges?.before).toContain("speed=fast");
        const changed = yield* Guide.read(id);
        expect(changed.members).toHaveLength(0);
        const history = yield* Versions.history((yield* Rules.resolvePaths).dir, changed);
        const back = yield* Adapters.rule({
          versionId: history.versions[0]!.id,
          expectedVersion: history.version,
        }).pipe(Effect.provide(callerLayer("codex", "main")));
        expect((yield* Rules.readConfig()).leadRules).toBe("New rules");
        expect((yield* accept(back)).memberChanges?.after).toContain("model=m");
        const ref = { threadId: id, proposalId: back.proposalId, itemId: back.items[0]!.itemId };
        expect(
          (yield* Proposals.mutate(
            { ...ref, expectedItemRevision: 1, clientRequestId: "undo" },
            "undo",
            [],
          )).results[0]?.ok,
        ).toBe(true);
        expect(
          (yield* Proposals.mutate(
            { ...ref, expectedItemRevision: 2, clientRequestId: "accept-again" },
            "accept",
            [],
          )).results[0]?.ok,
        ).toBe(true);
        expect(yield* Rules.readConfig()).toMatchObject({ leadRules: "Old rules", members: team });
      }),
    ),
);
it.effect(
  "requires a single client decision for a multiline personal edit and rejects an intervening mode change",
  () =>
    fixture(() =>
      Effect.gen(function* () {
        const cfg = {
          ...(yield* Rules.readConfig()),
          sharedRules: "- Old fact",
          personalMemoryWriteMode: "manual" as const,
        };
        yield* Rules.persistConfig(cfg);
        const propose = Adapters.personal({
          add: ["New fact", "Another fact"],
          remove: ["Old fact"],
        }).pipe(Effect.provide(callerLayer("codex", "main")));
        const first = yield* propose;
        if (first.status !== "pending") throw new Error("expected pending");
        expect(first.items).toHaveLength(1);
        const ref = {
          threadId: origin.threadId,
          proposalId: first.proposalId,
          itemId: first.items[0]!.itemId,
          expectedItemRevision: 0,
          clientRequestId: "accept",
        };
        expect((yield* Proposals.preview(ref, [])).changes).toMatchObject({
          before: expect.stringContaining("Old fact"),
          after: expect.stringContaining("Another fact"),
        });
        yield* Rules.persistConfig({ ...cfg, personalMemoryWriteMode: "auto" });
        expect((yield* Proposals.mutate(ref, "accept", [])).results[0]?.ok).toBe(false);
        expect((yield* Rules.readConfig()).sharedRules).toBe("- Old fact");
        yield* Rules.persistConfig(cfg);
        const second = yield* propose;
        if (second.status !== "pending") throw new Error("expected pending");
        expect(
          (yield* Proposals.mutate(
            { ...ref, proposalId: second.proposalId, itemId: second.items[0]!.itemId },
            "accept",
            [],
          )).results[0]?.ok,
        ).toBe(true);
        expect((yield* Rules.readConfig()).sharedRules).toBe("- New fact\n- Another fact\n");
      }),
    ),
);
it.effect(
  "restores the original evicted raw row and observes the current pitfall setting at confirmation",
  () =>
    fixture(() =>
      Effect.gen(function* () {
        const db = yield* SqlClient.SqlClient;
        const fields = {
          title: "Label",
          scene: "uiCopy" as const,
          avoid: "Repeat",
          want: "Save",
          recallWhen: "Button",
        };
        const sample = yield* Store.newEntry(fields);
        const old = JSON.stringify({
          ...sample,
          id: "0",
          author: "model",
          editedByUser: false,
          scene: "legacy label",
        });
        yield* db`INSERT INTO vibeboss_taste_entries(id,body,scene_checked) VALUES('0',${old},0)`;
        for (let i = 1; i < 200; i++) {
          const id = String(i);
          yield* db`INSERT INTO vibeboss_taste_entries(id,body,scene_checked) VALUES(${id},${JSON.stringify({ ...sample, id })},1)`;
        }
        const card = yield* Proposals.create(origin, [{ kind: "pitfall", ...fields }]);
        const ref = {
          threadId: origin.threadId,
          proposalId: card.proposalId,
          itemId: card.items[0]!.itemId,
        };
        const action = { ...ref, expectedItemRevision: 0, clientRequestId: "off" };
        const off = Layer.mock(Settings.ServerSettingsService)({
          getSettings: Effect.succeed({ ...DEFAULT_SERVER_SETTINGS, tasteMemoryEnabled: false }),
        });
        expect(
          (yield* Proposals.mutate(action, "accept", []).pipe(Effect.provide(off))).results[0]?.ok,
        ).toBe(false);
        expect(
          (yield* Proposals.mutate(
            { ...action, expectedItemRevision: 1, clientRequestId: "on" },
            "accept",
            [],
          )).results[0]?.ok,
        ).toBe(true);
        expect(yield* db`SELECT id FROM vibeboss_taste_entries WHERE id='0'`).toHaveLength(0);
        expect(
          (yield* Proposals.mutate(
            { ...action, expectedItemRevision: 2, clientRequestId: "undo" },
            "undo",
            [],
          )).results[0]?.ok,
        ).toBe(true);
        expect(
          yield* db`SELECT body,scene_checked FROM vibeboss_taste_entries WHERE id='0'`,
        ).toEqual([{ body: old, scene_checked: 0 }]);
        expect(yield* db`SELECT count(*) n FROM vibeboss_taste_entries`).toEqual([{ n: 200 }]);
      }),
    ),
);

it.effect(
  "separates identical proposal IDs across environments and spends a shown revision once",
  () =>
    fixture(({ file, original }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const local = yield* Proposals.create(
          origin,
          [{ kind: "file", path: file, text: "Local" }],
          { clientRequestId: "shared-id" },
        );
        yield* fixture(({ file: other, original }) =>
          Effect.gen(function* () {
            const remote = yield* Proposals.create(
              origin,
              [{ kind: "file", path: other, text: "Remote" }],
              { clientRequestId: "shared-id" },
            );
            expect(remote.proposalId).toBe(local.proposalId);
            const ref = {
              threadId: origin.threadId,
              proposalId: local.proposalId,
              itemId: local.items[0]!.itemId,
              expectedItemRevision: 0,
            };
            expect((yield* Proposals.preview(ref, ["filesystem:read"])).displayPath).toBe(other);
            const results = yield* Effect.forEach(
              ["window-A", "window-B"],
              (clientRequestId) =>
                Proposals.mutate({ ...ref, clientRequestId }, "accept", ["filesystem:write"]),
              { concurrency: 2 },
            );
            expect(results.map((r) => r.results[0]?.ok).sort()).toEqual([false, true]);
            expect(yield* fs.readFileString(other)).toBe(original + "Remote\n");
          }),
        );
        expect(yield* fs.readFileString(file)).toBe(original);
        expect((yield* Proposals.listForThread(origin.threadId))[0]?.items[0]?.state).toBe(
          "pending",
        );
      }),
    ),
);
it.effect(
  "previews a new project file without creating it, appends decisions at EOF and rejects ambiguous replacement",
  () =>
    fixture(({ root }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem,
          path = yield* Path.Path;
        const base = path.join(root, ".vibeboss-memory");
        yield* fs.makeDirectory(base);
        const shared = path.join(base, "decisions.md");
        yield* fs.writeFileString(shared, "## One\n1. A\n## Two\n2. B\n");
        expect(
          yield* Proposals.create(origin, [
            { kind: "project_memory", path: "spec/new.md", text: "Rule" },
          ]).pipe(Effect.flip),
        ).toMatchObject({ detail: expect.stringContaining("介绍") });
        const valid = yield* Proposals.create(origin, [
          { kind: "project_memory", path: "decisions.md", text: "A new decision", section: "One" },
          {
            kind: "project_memory",
            path: "spec/new.md",
            text: "# New\n介绍：使用前阅读\n## Section\nRule",
          },
        ]);
        const ref = { threadId: origin.threadId, proposalId: valid.proposalId };
        expect(
          (yield* Proposals.preview({ ...ref, itemId: valid.items[1]!.itemId }, [])).changes.after,
        ).toContain("## Section");
        expect(yield* fs.exists(path.join(base, "spec"))).toBe(false);
        yield* Proposals.mutate(
          { ...ref, expectedProposalRevision: 0, clientRequestId: "save" },
          "accept",
          [],
        );
        expect(yield* fs.readFileString(shared)).toBe(
          "## One\n1. A\n## Two\n2. B\nA new decision\n",
        );
        const cfg = yield* Rules.readConfig();
        yield* Rules.persistConfig({ ...cfg, leadRules: "Old line\nOld line" });
        for (const before of ["Missing", "Old line"])
          expect(
            (yield* Effect.result(
              Proposals.create(origin, [
                { kind: "lead_rules", mode: "replace", before, after: "Line" },
              ]),
            ))._tag,
          ).toBe("Failure");
      }),
    ),
);

it.effect(
  "reads full automatic personal changes privately and keeps the write time through retries",
  () =>
    fixture(() =>
      Effect.gen(function* () {
        const initial = "Unrelated private fact";
        const removed = "Previous fact";
        yield* Rules.persistConfig({
          ...(yield* Rules.readConfig()),
          sharedRules: "- " + initial + "\n- " + removed + "\n",
        });
        const fact = "x".repeat(650) + " personal ending";
        const first = "2026-12-06T08:42:00.000Z";
        const later = "2026-12-06T09:30:00.000Z";
        yield* TestClock.setTime(Date.parse(first));
        const card = yield* Proposals.automaticPersonal(origin, {
          kind: "personal_edit",
          mode: "auto",
          edit: { add: [fact], remove: [removed] },
        });
        const item = card.items[0]!;
        const ref = { threadId: card.threadId, proposalId: card.proposalId, itemId: item.itemId };
        expect(item).toMatchObject({ textTruncated: true, savedAt: first });
        expect(item.text.length).toBeLessThanOrEqual(600);
        expect(JSON.stringify(card)).not.toContain("personal ending");
        const detail = yield* Proposals.preview(ref, []);
        expect(detail.fullText).toBe("- - " + removed + "\n+ - " + fact);
        expect(detail.fullText).not.toContain(initial);
        expect(detail.savedAt).toBe(first);
        const undo = yield* Proposals.mutate(
          { ...ref, expectedItemRevision: item.revision, clientRequestId: "undo" },
          "undo",
          [],
        );
        expect(undo.proposal.items[0]?.savedAt).toBeUndefined();
        expect((yield* Proposals.preview(ref, [])).fullText).toBe(detail.fullText);
        yield* TestClock.setTime(Date.parse(later));
        const args = {
          ...ref,
          expectedItemRevision: undo.proposal.items[0]!.revision,
          clientRequestId: "redo",
        };
        expect((yield* Proposals.mutate(args, "redo", [])).proposal.items[0]?.savedAt).toBe(later);
        yield* TestClock.adjust("1 minute");
        expect((yield* Proposals.mutate(args, "redo", [])).proposal.items[0]?.savedAt).toBe(later);
        expect((yield* Proposals.preview(ref, [])).savedAt).toBe(later);
        // A trace persisted before summaries carried metadata still has its original delta.
        const db = yield* SqlClient.SqlClient;
        yield* db`UPDATE vibeboss_memory_proposals SET body=json_remove(body,
    '$.targets[0].display.textTruncated','$.targets[0].display.savedAt','$.targets[0].delta.savedAt',
    '$.card.items[0].textTruncated','$.card.items[0].savedAt') WHERE id=${card.proposalId}`;
        expect(
          (yield* Proposals.listForThread(card.threadId))[0]?.items[0]?.textTruncated,
        ).toBeUndefined();
        const legacy = yield* Proposals.preview(ref, []);
        expect(legacy.fullText).toBe(detail.fullText);
        expect(legacy.savedAt).toBeUndefined();
      }),
    ),
);

it.effect(
  "keeps complete pitfall add, edit and removal traces and exposes the writing conversation on the settings list",
  () =>
    fixture(() =>
      Effect.gen(function* () {
        const db = yield* SqlClient.SqlClient;
        const first = "2026-12-06T08:42:00.000Z",
          second = "2026-12-06T09:23:00.000Z";
        const fields = {
          title: "Buttons",
          scene: "uiCopy" as const,
          avoid: "a".repeat(350),
          want: "b".repeat(350),
          recallWhen: "Button labels",
        };
        const body = (title: string) =>
          [
            title,
            "别做成：" + fields.avoid,
            "要做成：" + fields.want,
            "适用时机：" + fields.recallWhen,
          ].join("\n");
        const manual = yield* Proposals.create(origin, [{ kind: "pitfall", ...fields }]);
        const ref = {
          threadId: manual.threadId,
          proposalId: manual.proposalId,
          itemId: manual.items[0]!.itemId,
        };
        expect((yield* Proposals.preview(ref, [])).savedAt).toBeUndefined();
        yield* TestClock.setTime(Date.parse(first));
        const accepted = yield* Proposals.mutate(
          { ...ref, clientRequestId: "save", expectedItemRevision: 0 },
          "accept",
          [],
        );
        expect(accepted.proposal.items[0]?.savedAt).toBe(first);
        const original = accepted.proposal.items[0]!.viewTarget!.id;
        const handAdded = yield* Store.create(db, fields);
        const rows = () => Store.list(db, false, true).pipe(Effect.map((x) => x.entries));
        expect((yield* rows()).find((e) => e.id === original)).toMatchObject({
          originThread: { threadId: origin.threadId, title: origin.title, at: first },
          createdAt: first,
          editedByUser: true,
          author: "user",
          sources: [],
        });
        const source = { ...origin, title: "Design review", threadId: ThreadId.make("review") };
        yield* TestClock.setTime(Date.parse(second));
        const quote = {
          threadId: source.threadId,
          threadTitle: source.title,
          quote: "Original quotation",
          at: first,
        };
        const auto = yield* Proposals.automaticPitfall(
          source,
          { kind: "add", fields, source: quote },
          "new",
        );
        expect((yield* rows()).find((e) => e.id === auto)).toMatchObject({
          originThread: { threadId: source.threadId, title: source.title, at: second },
          editedByUser: false,
          author: "model",
          sources: [quote],
        });
        yield* Proposals.automaticPitfall(
          source,
          {
            kind: "update",
            id: original,
            expectedVersion: 1,
            fields: { ...fields, title: "Updated buttons" },
          },
          "edit",
        );
        expect((yield* rows()).find((e) => e.id === original)).toMatchObject({
          createdAt: first,
          originThread: { threadId: origin.threadId, title: origin.title, at: first },
          sources: [],
        });
        yield* Proposals.automaticPitfall(
          origin,
          {
            kind: "update",
            id: handAdded.id,
            expectedVersion: 1,
            fields: { ...fields, title: "From chat" },
          },
          "attribute-manual",
        );
        expect((yield* rows()).find((e) => e.id === handAdded.id)).toMatchObject({
          createdAt: first,
          originThread: { threadId: origin.threadId, title: origin.title, at: second },
          sources: [],
        });
        yield* Proposals.automaticPitfall(
          source,
          { kind: "remove", id: original, expectedVersion: 2 },
          "remove",
        );
        const cards = yield* Proposals.listForThread(source.threadId);
        expect(cards).toHaveLength(3);
        for (const card of cards) {
          const row = card.items[0]!;
          expect(row.textTruncated).toBe(true);
          expect(row.text.length).toBeLessThanOrEqual(600);
          const detail = yield* Proposals.preview(
            { threadId: source.threadId, proposalId: card.proposalId, itemId: row.itemId },
            [],
          );
          expect(detail.fullText).toBe(
            body(row.changeKind === "add" ? "Buttons" : "Updated buttons"),
          );
          expect(detail.savedAt).toBe(second);
        }
      }),
    ),
);

it.effect("undo after delivery preserves counts on redo and protects a later edit", () =>
  fixture(() =>
    Effect.gen(function* () {
      const db = yield* SqlClient.SqlClient;
      const fields = {
        scene: "code" as const,
        title: "Types",
        avoid: "Unclear types",
        want: "Clear types",
        recallWhen: "Review",
      };
      const id = yield* Proposals.automaticPitfall(origin, { kind: "add", fields }, "message");
      const [card] = yield* Proposals.listForThread(origin.threadId);
      const ref = {
        threadId: origin.threadId,
        proposalId: card!.proposalId,
        itemId: card!.items[0]!.itemId,
      };
      const delivered = Store.counted((yield* Store.get(db, id))!, "2026-11-30", {
        tasks: 1,
        injections: 1,
      });
      yield* Store.save(db, delivered);
      yield* Proposals.mutate(
        { ...ref, expectedItemRevision: 0, clientRequestId: "undo" },
        "undo",
        [],
      );
      expect(yield* Store.get(db, id)).toBeNull();
      yield* Proposals.mutate(
        { ...ref, expectedItemRevision: 1, clientRequestId: "redo" },
        "redo",
        [],
      );
      const restored = (yield* Store.get(db, id))!;
      expect(restored.weeklyHits).toEqual(delivered.weeklyHits);
      yield* Store.change(db, {
        id,
        expectedVersion: restored.version,
        fields: { ...fields, title: "Hand edit" },
      });
      const result = yield* Proposals.mutate(
        { ...ref, expectedItemRevision: 2, clientRequestId: "undo-again" },
        "undo",
        [],
      );
      expect(result.results[0]?.error?.code).toBe("conflict");
      expect((yield* Store.get(db, id))?.title).toBe("Hand edit");
    }),
  ),
);

it.effect(
  "undo and redo retain newer sources and counts while invalidating private questions",
  () =>
    fixture(() =>
      Effect.gen(function* () {
        const db = yield* SqlClient.SqlClient;
        const fields = {
          title: "Buttons",
          scene: "uiCopy" as const,
          avoid: "Submit",
          want: "Save",
          recallWhen: "Button labels",
        };
        const entry = yield* Store.create(db, fields);
        const id = entry.id;
        yield* Proposals.automaticPitfall(
          origin,
          {
            kind: "update",
            id,
            expectedVersion: 1,
            fields: { ...fields, exception: "Quotations" },
          },
          "edit",
        );
        const [card] = yield* Proposals.listForThread(origin.threadId);
        const ref = {
          threadId: origin.threadId,
          proposalId: card!.proposalId,
          itemId: card!.items[0]!.itemId,
        };
        expect((yield* Proposals.preview(ref, [])).fullText).toContain("例外：Quotations");
        const latest = (yield* Store.get(db, id))!;
        const sources = [
          {
            quote: "New evidence",
            threadId: origin.threadId,
            threadTitle: origin.title,
            at: entry.createdAt,
          },
        ];
        yield* Store.save(db, { ...latest, sources });
        yield* TestClock.setTime(Date.parse("2026-11-30T12:00:00Z"));
        yield* delivery(
          db,
          yield* Deferred.make<void>(),
          origin.threadId,
          origin.runId,
          [id],
          [id],
          1,
          {
            strategy: "keyword",
            status: "selected",
            validJudgments: 0,
            keywordHits: 1,
            selectedCount: 1,
            noteChars: 12,
            entryVersions: { [id]: latest.version },
          },
        ).accepted;
        yield* db`UPDATE vibeboss_taste_entries SET body=json_set(body,'$.judgment',json('{"entryVersion":2,"ruleVersion":1,"question":"Old?"}')) WHERE id=${id}`;
        const undo = { ...ref, expectedItemRevision: 0, clientRequestId: "undo" };
        yield* Proposals.mutate(undo, "undo", []);
        yield* Proposals.mutate(undo, "undo", []);
        const restored = (yield* Store.get(db, id))!;
        expect(restored).toMatchObject({ version: 3, sources, weeklyHits: [{ injections: 1 }] });
        expect(restored.exception).toBeUndefined();
        expect(restored).not.toHaveProperty("undoVersion");
        expect(
          yield* db`SELECT 1 FROM vibeboss_taste_entries WHERE json_extract(body,'$.judgment') IS NOT NULL`,
        ).toHaveLength(0);
        yield* Store.save(db, Store.counted(restored, "2026-11-30", { tasks: 1 }));
        yield* Proposals.mutate(
          { ...ref, expectedItemRevision: 1, clientRequestId: "redo" },
          "redo",
          [],
        );
        expect(yield* Store.get(db, id)).toMatchObject({
          exception: "Quotations",
          version: 4,
          sources,
          weeklyHits: [{ injections: 1, tasks: 2 }],
        });
      }),
    ),
);

const preference = {
  scene: "ui" as const,
  title: "嵌套卡片",
  avoid: "多层边框",
  want: "单层边框",
  recallWhen: "设计卡片",
};
const evidence = (quote: string) => ({
  quote,
  threadTitle: origin.title,
  threadId: origin.threadId,
  at: "2026-12-01T10:00:00.000Z",
});
const replace = (id: string, title: string, version = 1) =>
  Proposals.automaticPitfall(
    origin,
    {
      kind: "supersede",
      id,
      expectedVersion: version,
      source: evidence(title),
      fields: { ...preference, title, want: title },
      related: [],
    },
    title,
  );
const getAction = (entryId: string) =>
  Effect.gen(function* () {
    const card = (yield* Proposals.listForThread(origin.threadId)).find(
      (c) => c.items[0]?.tasteResult?.entryId === entryId,
    )!;
    const item = card.items[0]!;
    return {
      threadId: origin.threadId,
      proposalId: card.proposalId,
      itemId: item.itemId,
      expectedItemRevision: item.revision,
    };
  });

it.effect(
  "only the latest replacement is active, and restoring each step preserves original links without inheriting them",
  () =>
    fixture(() =>
      Effect.gen(function* () {
        const db = yield* SqlClient.SqlClient;
        const a = yield* Store.create(db, preference, evidence("initial"));
        const peer = yield* Store.create(db, { ...preference, title: "页面留白" });
        yield* Links.setRelation(db, {
          id: a.id,
          expectedVersion: 1,
          relatedId: peer.id,
          expectedRelatedVersion: 1,
          connected: true,
        });
        const b = yield* replace(a.id, "双层边框");
        const c = yield* replace(b, "三层边框");
        expect((yield* Store.list(db, true, true)).entries.map((e) => e.id).sort()).toEqual(
          [peer.id, c].sort(),
        );
        expect(
          (yield* Store.list(db, true, true, "superseded")).entries.map((e) => e.id).sort(),
        ).toEqual([a.id, b].sort());
        expect(yield* Links.detail(db, a.id, false)).toMatchObject({
          entry: { sources: [], supersededBy: b },
          replacement: { id: b },
          restoreId: null,
        });
        expect(yield* Links.detail(db, peer.id, true)).toMatchObject({ relations: [] });
        expect(yield* Links.detail(db, c, true)).toMatchObject({
          relations: [],
          replaces: [{ id: b }],
        });
        expect(
          (yield* Effect.result(
            Store.change(db, { id: b, expectedVersion: 2, fields: preference }),
          ))._tag,
        ).toBe("Failure");
        const request = { ...(yield* getAction(c)), clientRequestId: "undo-c" };
        expect((yield* Proposals.mutate(request, "undo", [])).results[0]?.ok).toBe(true);
        expect(yield* Store.get(db, b)).toMatchObject({ version: 3 });
        expect(yield* Store.get(db, c)).toBeNull();
        const ref = yield* getAction(b);
        const restore = {
          id: a.id,
          expectedVersion: 2,
          restoreId: ref.proposalId,
          clientRequestId: "restore-a",
        };
        expect((yield* Links.detail(db, a.id, true)).restoreId).toBe(ref.proposalId);
        const deleted = Layer.mock(Orchestrator.OrchestratorV2)({
          getThreadShell: () => Effect.succeed(null),
        });
        yield* Proposals.restoreTaste(restore).pipe(Effect.provide(deleted));
        yield* Proposals.restoreTaste(restore).pipe(Effect.provide(deleted));
        expect(yield* Store.get(db, b)).toBeNull();
        expect(yield* Store.get(db, a.id)).toMatchObject({ version: 3 });
        expect(yield* Links.detail(db, peer.id, true)).toMatchObject({ relations: [{ id: a.id }] });
        for (const id of [b, c]) {
          const action = { ...(yield* getAction(id)), clientRequestId: "redo-" + id };
          expect((yield* Proposals.mutate(action, "redo", [])).results[0]?.ok).toBe(true);
        }
        expect((yield* Store.list(db, true, true)).entries.map((e) => e.id).sort()).toEqual(
          [peer.id, c].sort(),
        );
        const live = (yield* Store.get(db, c))!;
        yield* Store.change(db, {
          id: c,
          expectedVersion: live.version,
          fields: { ...preference, title: "手改" },
        });
        expect(
          (yield* Effect.result(
            Proposals.restoreTaste({
              id: b,
              expectedVersion: (yield* Store.get(db, b))!.version,
              restoreId: request.proposalId,
              clientRequestId: "conflict",
            }),
          ))._tag,
        ).toBe("Failure");
        expect((yield* Store.get(db, c))?.title).toBe("手改");
        expect((yield* Store.get(db, b))?.supersededBy).toBe(c);
      }),
    ),
);
it.effect(
  "revokes just the superseded requirement in the receiving session, including after undo",
  () =>
    fixture(() =>
      Effect.gen(function* () {
        const db = yield* SqlClient.SqlClient;
        const a = yield* Store.create(db, preference, evidence("initial"));
        const stop = yield* Deferred.make<void>();
        const resolver = yield* SecretResolver.SecretResolver;
        const pick = (
          run: string,
          priorAttempts: Record<string, string>,
          nativeThreadId = "native",
        ) =>
          Effect.gen(function* () {
            return yield* Recall.forTurn(
              {
                db,
                settings: DEFAULT_SERVER_SETTINGS,
                resolver,
                entries: yield* Store.entries(db),
                stop,
              },
              origin.threadId,
              RunId.make(run),
              "设计卡片",
              Effect.succeed({
                currentEvent: "user",
                previousUser: null,
                previousAssistant: null,
                delegatedTasks: [],
                priorAttempts,
                target: {
                  attemptId: run,
                  nativeThreadId,
                  providerThreadId: "provider",
                  compactionId: null,
                  resetRunId: null,
                },
              }),
            );
          });
        const first = yield* pick("a", {});
        expect(first?.note).toContain(a.title);
        yield* first!.accepted;
        const b = yield* replace(a.id, "双层边框");
        expect((yield* pick("b", { a: "a" }, "different"))?.note).not.toContain("作废");
        const second = yield* pick("b", { a: "a" });
        expect(second?.note).toContain("原要求「嵌套卡片」已作废，以本条为准。");
        expect(second?.note).not.toContain(a.want);
        yield* second!.accepted;
        expect((yield* pick("c", { a: "a", b: "b" }))?.note).toBe("");
        yield* Proposals.mutate({ ...(yield* getAction(b)), clientRequestId: "undo" }, "undo", []);
        const undone = yield* pick("d", { a: "a", b: "b" });
        expect(undone?.note).toContain("原要求「双层边框」已作废，以本条为准。");
        expect(undone?.note).toContain(a.want);
      }).pipe(Effect.provide(Layer.mock(SecretResolver.SecretResolver)({}))),
    ),
);
it.effect(
  "merges only the delta, reverts its links and source while keeping later evidence and never overwrites a manual link",
  () =>
    fixture(() =>
      Effect.gen(function* () {
        const db = yield* SqlClient.SqlClient;
        const e = yield* Store.create(db, preference, evidence("first"));
        const peer = yield* Store.create(db, preference);
        const merge = {
          kind: "merge" as const,
          id: e.id,
          expectedVersion: 1,
          exception: "原样照抄",
          source: evidence("exception"),
          related: [{ id: peer.id, reason: "同一张卡片" }],
        };
        yield* Proposals.automaticPitfall(origin, merge, "merge");
        const ref = yield* getAction(e.id);
        expect(yield* Links.detail(db, e.id, true)).toMatchObject({
          entry: {
            version: 2,
            editedByUser: false,
            exception: "原样照抄",
            weeklyHits: [{ corrections: 1 }],
          },
          relations: [{ id: peer.id, origin: "automatic" }],
        });
        yield* Proposals.automaticPitfall(
          origin,
          { kind: "duplicate", id: e.id, expectedVersion: 2, source: evidence("later") },
          "later",
        );
        expect(
          (yield* Proposals.mutate({ ...ref, clientRequestId: "undo" }, "undo", [])).results[0]?.ok,
        ).toBe(true);
        const restored = yield* Links.detail(db, e.id, true);
        expect(restored.entry.exception).toBeUndefined();
        expect(restored).toMatchObject({
          entry: {
            version: 3,
            sources: [evidence("first"), evidence("later")],
            weeklyHits: [{ corrections: 0 }],
          },
          relations: [],
        });
        expect(
          (yield* Proposals.mutate(
            { ...ref, expectedItemRevision: 1, clientRequestId: "redo" },
            "redo",
            [],
          )).results[0]?.ok,
        ).toBe(true);
        yield* Links.setRelation(db, {
          id: e.id,
          expectedVersion: 4,
          relatedId: peer.id,
          expectedRelatedVersion: 1,
          connected: false,
        });
        expect(
          (yield* Proposals.mutate(
            { ...ref, expectedItemRevision: 2, clientRequestId: "again" },
            "undo",
            [],
          )).results[0]?.ok,
        ).toBe(false);
        expect(yield* Links.detail(db, e.id, true)).toMatchObject({
          entry: { version: 4, exception: "原样照抄" },
          relations: [],
        });
      }),
    ),
);
it.effect("rolls back rows, links and evidence together if the receipt cannot be saved", () =>
  fixture(() =>
    Effect.gen(function* () {
      const db = yield* SqlClient.SqlClient;
      const e = yield* Store.create(db, preference, evidence("first"));
      const peer = yield* Store.create(db, preference);
      yield* db`CREATE TRIGGER broken_receipt BEFORE INSERT ON vibeboss_memory_outbox BEGIN SELECT RAISE(ABORT,'offline'); END`;
      const write = Proposals.automaticPitfall(
        origin,
        {
          kind: "merge",
          id: e.id,
          expectedVersion: 1,
          source: evidence("exception"),
          exception: "原样照抄",
          related: [{ id: peer.id, reason: "同一张卡片" }],
        },
        "fail",
      );
      expect((yield* Effect.result(write))._tag).toBe("Failure");
      expect(yield* Store.get(db, e.id)).toEqual(e);
      expect(yield* db`SELECT * FROM vibeboss_taste_links`).toEqual([]);
      expect(yield* db`SELECT * FROM vibeboss_memory_proposals`).toEqual([]);
    }),
  ),
);
it.effect(
  "counts only effective rows at 200, protects a replacement and never resurrects its predecessor on deletion",
  () =>
    fixture(() =>
      Effect.gen(function* () {
        const db = yield* SqlClient.SqlClient;
        const a = yield* Store.create(db, preference, evidence("first"));
        const user = yield* Store.newEntry(preference);
        for (let i = 1; i < 200; i++) {
          const id = "manual-" + i;
          yield* db`INSERT INTO vibeboss_taste_entries(id,body,scene_checked) VALUES(${id},${JSON.stringify({ ...user, id })},1)`;
        }
        const b = yield* replace(a.id, "新版");
        expect((yield* Store.list(db, true, true)).entries).toHaveLength(200);
        expect(yield* Store.entries(db)).toHaveLength(201);
        expect((yield* Effect.result(Store.create(db, preference)))._tag).toBe("Failure");
        yield* Store.change(db, { id: b, expectedVersion: 1 });
        expect((yield* Store.list(db, true, true)).entries).toHaveLength(199);
        expect(yield* Links.detail(db, a.id, true)).toMatchObject({
          entry: { supersededBy: b },
          replacement: null,
          restoreId: null,
        });
        yield* Store.create(db, preference);
        expect((yield* Store.list(db, true, true)).entries).toHaveLength(200);
      }),
    ),
);

it.effect(
  "allows a source-only write after a restore to be undone without losing the restored version or newer observations",
  () =>
    fixture(() =>
      Effect.gen(function* () {
        const db = yield* SqlClient.SqlClient;
        const a = yield* Store.create(db, preference, evidence("first"));
        const b = yield* replace(a.id, "新版");
        const undo = { ...(yield* getAction(b)), clientRequestId: "undo" };
        expect((yield* Proposals.mutate(undo, "undo", [])).results[0]?.ok).toBe(true);
        yield* Proposals.automaticPitfall(
          origin,
          { kind: "duplicate", source: evidence("duplicate"), id: a.id, expectedVersion: 3 },
          "duplicate",
        );
        const ref = yield* getAction(a.id);
        const latest = (yield* Store.get(db, a.id))!;
        yield* Store.save(db, { ...latest, sources: [...latest.sources, evidence("later")] });
        expect(
          (yield* Proposals.mutate({ ...ref, clientRequestId: "undo" }, "undo", [])).results[0]?.ok,
        ).toBe(true);
        expect(yield* Store.get(db, a.id)).toMatchObject({
          version: 3,
          sources: [evidence("first"), evidence("later")],
          weeklyHits: [],
        });
        expect(
          (yield* Proposals.mutate(
            { ...ref, expectedItemRevision: 1, clientRequestId: "redo" },
            "redo",
            [],
          )).results[0]?.ok,
        ).toBe(true);
        expect((yield* Store.get(db, a.id))?.sources.map((s) => s.quote).sort()).toEqual([
          "duplicate",
          "first",
          "later",
        ]);
      }),
    ),
);

it.effect(
  "leaves a replaced rule file alone after confirming a proposal without scheduling retries",
  () =>
    fixture(() =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const providers = [
          {
            instanceId: ProviderInstanceId.make("codex"),
            driver: ProviderDriverKind.make("codex"),
            enabled: true,
          } as ServerProvider,
        ];
        const file = (yield* Rules.syncRules(providers)).state.files[0]!.path;
        yield* fs.writeFileString(file, "manual replacement");
        const proposal = yield* Proposals.create(origin, [
          { kind: "lead_rules", mode: "append", text: "Use short replies" },
        ]);
        const saved = yield* Proposals.mutate(
          {
            threadId: origin.threadId,
            proposalId: proposal.proposalId,
            itemId: proposal.items[0]!.itemId,
            expectedItemRevision: 0,
            clientRequestId: "external",
          },
          "accept",
          ["filesystem:write", "filesystem:read"],
        ).pipe(
          Effect.provide(
            Layer.mock(Providers.ProviderRegistry)({ getProviders: Effect.succeed(providers) }),
          ),
        );
        expect(saved.proposal.items[0]?.externalFiles).toEqual([file]);
        expect(saved.proposal.items[0]?.syncState).not.toEqual("pending");
        expect(yield* fs.readFileString(file)).toEqual("manual replacement");
      }),
    ),
);
