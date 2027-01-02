import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId, ProjectId, RunId, NodeId } from "@t3tools/contracts/baseSchemas";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FileSystem from "effect/FileSystem";
import * as Config from "../../config.ts";
import * as Rules from "../VibeBoss.ts";
import { ensureVibeBossSchema } from "../VibeBossSchema.ts";
import * as Store from "../taskCards/TaskCardStore.ts";
import * as Agent from "./SuperAgent.ts";
import * as Identity from "./Identity.ts";
import * as Profile from "./Profile.ts";

const env = Layer.merge(
  NodeSqliteClient.layer({ filename: ":memory:" }),
  Config.layerTest(".", { prefix: "super-profile-" }),
).pipe(Layer.provideMerge(NodeServices.layer));
const setup = Effect.gen(function* () {
  yield* ensureVibeBossSchema();
  const store = yield* Store.make;
  const agent = yield* Agent.make(store);
  const environmentId = EnvironmentId.make("host");
  const host = { environmentId, label: "Host", epoch: 1, claimedAt: "1970-01-01T00:00:00.000Z" };
  yield* agent.update((s) => ({
    ...s,
    host,
    threadId: Identity.threadId,
    projectId: Identity.projectId,
  }));
  const root = yield* Identity.root;
  const events: Array<{ undone: boolean; id: string }> = [];
  const profile = yield* Profile.make({
    root,
    environmentId,
    state: agent.state,
    providers: Effect.succeed([]),
    store,
    remember: (event) =>
      Effect.sync(() => {
        events.push(event);
      }),
  });
  return { profile, agent, store, events, root, host };
});
it.effect(
  "keeps local files private, cites immutable passages and records undo and restore on the same row",
  () =>
    Effect.gen(function* () {
      const { profile, agent, store, events, root, host } = yield* setup;
      yield* store.create({
        id: "ticket",
        projectId: ProjectId.make("p"),
        projectTitle: "Test",
        kind: "feature",
        title: "Ship it",
        description: "Ship",
        origin: "superAgent",
        stage: "draft",
        size: "medium",
      });
      const position = { runId: RunId.make("r"), nodeId: NodeId.make("n") };
      yield* profile.write({ path: "current.md", content: "Ask first.\n\nRead docs." }, position);
      yield* profile.write({ path: "decisions.md", append: "#1 Shipped." }, position);
      const first = yield* profile.get;
      expect(first.knownDays).toBe(1);
      const story = first.chapters.story[0]!;
      expect(story.card?.ref?.id).toBe("ticket");
      expect(yield* profile.citation(story.id)).toMatchObject({
        text: "#1 Shipped.",
        card: { id: "ticket" },
        at: expect.any(String),
        source: expect.any(String),
      });
      const id = first.chapters.manner[1]!.id;
      yield* profile.write({
        path: "current.md",
        oldText: "Ask first.",
        newText: "Plan.\n\nAsk first.",
      });
      expect((yield* profile.citation(id)).text).toBe("Read docs.");
      const current = yield* profile.get;
      const edited = yield* profile.save({
        chapter: "manner",
        passageId: id,
        text: "Read guides.",
        expectedRevision: current.revision,
      });
      expect((yield* profile.citation(id)).text).toBe("Read docs.");
      const changeId = (yield* profile.history)[0]!.id;
      const next = yield* profile.save({
        chapter: "manner",
        passageId: edited.chapters.manner[0]!.id,
        text: "Plan carefully.",
        expectedRevision: edited.revision,
      });
      const undone = yield* profile.undo({ changeId, expectedRevision: next.revision });
      expect(undone.chapters.manner.map((p) => p.text)).toEqual([
        "Plan carefully.",
        "Ask first.",
        "Read docs.",
      ]);
      const restored = yield* profile.undo({
        changeId,
        restore: true,
        expectedRevision: undone.revision,
      });
      expect(restored.chapters.manner[2]?.text).toBe("Read guides.");
      const changed = yield* profile.save({
        chapter: "manner",
        passageId: restored.chapters.manner[2]!.id,
        text: "Read more.",
        expectedRevision: restored.revision,
      });
      expect(
        (yield* Effect.flip(profile.undo({ changeId, expectedRevision: changed.revision }))).code,
      ).toBe("conflict");
      expect(
        (yield* Effect.flip(
          profile.save({
            chapter: "manner",
            passageId: changed.chapters.manner[0]!.id,
            text: "字".repeat(4000),
            expectedRevision: changed.revision,
          }),
        )).code,
      ).toBe("failed");
      expect(
        (yield* (yield* FileSystem.FileSystem).readDirectory(root + "/.vibeboss-memory")).sort(),
      ).toEqual(["current.md", "decisions.md"]);
      const remembered = events[1]!.id;
      const removed = yield* profile.undo({
        changeId: remembered,
        expectedRevision: changed.revision,
      });
      expect(removed.chapters.story).toHaveLength(0);
      expect(events.at(-1)).toMatchObject({ id: remembered, undone: true });
      yield* profile.undo({
        changeId: remembered,
        expectedRevision: removed.revision,
        restore: true,
      });
      expect(events.at(-1)).toMatchObject({ id: remembered, undone: false });
      yield* agent.update((s) => ({
        ...s,
        host: { ...host, environmentId: EnvironmentId.make("other") },
      }));
      expect(
        (yield* Effect.flip(profile.write({ path: "decisions.md", append: "remote" }))).code,
      ).toBe("not_host");
      expect((yield* Effect.flip(profile.get)).code).toBe("not_host");
    }).pipe(Effect.provide(env)),
);
it.effect("edits one personal memory line without dropping other lines or headings", () =>
  Effect.gen(function* () {
    const { profile } = yield* setup;
    yield* Rules.persistConfig({
      ...(yield* Rules.readConfig()),
      sharedRules: "# 关于我\n- 常说的词：好、继续，走\n- 喜欢表格",
    });
    const first = yield* profile.get;
    expect(first.words).toEqual(["好", "继续", "走"]);
    const passage = first.chapters.about.at(-1)!;
    const changed = yield* profile.save({
      chapter: "about",
      passageId: passage.id,
      text: "喜欢图",
      expectedRevision: first.revision,
    });
    expect((yield* Rules.readConfig()).sharedRules).toBe(
      "# 关于我\n- 常说的词：好、继续，走\n- 喜欢图",
    );
    const changeId = (yield* profile.history)[0]!.id;
    expect(
      (yield* Effect.flip(profile.undo({ changeId, expectedRevision: first.revision }))).code,
    ).toBe("conflict");
    yield* profile.undo({ changeId, expectedRevision: changed.revision });
    expect((yield* Rules.readConfig()).sharedRules).toContain("- 喜欢表格");
    expect((yield* profile.citation(passage.id)).text).toBe("喜欢表格");
    expect((yield* Effect.flip(profile.citation("missing"))).code).toBe("not_found");
  }).pipe(Effect.provide(env)),
);

it.effect(
  "rejects undo if the same passage was later extended or the old text only appears in another passage",
  () =>
    Effect.gen(function* () {
      const { profile } = yield* setup;
      yield* profile.write({ path: "current.md", content: "Old" });
      const a = yield* profile.get;
      const b = yield* profile.save({
        chapter: "manner",
        passageId: a.chapters.manner[0]!.id,
        text: "New",
        expectedRevision: a.revision,
      });
      const changeId = (yield* profile.history)[0]!.id;
      const c = yield* profile.save({
        chapter: "manner",
        passageId: b.chapters.manner[0]!.id,
        text: "New with extra information",
        expectedRevision: b.revision,
      });
      expect(
        (yield* Effect.flip(profile.undo({ changeId, expectedRevision: c.revision }))).code,
      ).toBe("conflict");
    }).pipe(Effect.provide(env)),
);
it.effect(
  "shows each item of a list in the working notes as its own passage without markdown",
  () =>
    Effect.gen(function* () {
      const { profile, events } = yield* setup;
      const position = { runId: RunId.make("r"), nodeId: NodeId.make("n") };
      const before =
        "# 工作习惯\n- 先说结论。\n  再说为什么。\n- 周五出周报。\n\n## 临时安排\n1. 今天不打扰。\n";
      yield* profile.write({ path: "current.md", content: before }, position);
      const first = yield* profile.get;
      expect(first.chapters.manner.map((p) => p.text)).toEqual([
        "先说结论。\n  再说为什么。",
        "周五出周报。",
        "今天不打扰。",
      ]);
      const saved = yield* profile.save({
        chapter: "manner",
        passageId: first.chapters.manner[1]!.id,
        text: "周四出周报。",
        expectedRevision: first.revision,
      });
      const file = (yield* Identity.root) + "/.vibeboss-memory/current.md";
      const read = (yield* FileSystem.FileSystem).readFileString(file);
      expect(yield* read).toBe(before.replace("周五", "周四"));
      yield* profile.undo({
        changeId: (yield* profile.history)[0]!.id,
        expectedRevision: saved.revision,
      });
      expect(yield* read).toBe(before);
      yield* profile.write(
        {
          path: "current.md",
          oldText: "- 周五出周报。",
          newText: "- 发版前先问。\n- 周五出周报。",
        },
        position,
      );
      expect(events.at(-1)).toMatchObject({ after: "发版前先问。" });
      yield* profile.undo({
        changeId: (yield* profile.history)[0]!.id,
        expectedRevision: (yield* profile.get).revision,
      });
      expect(yield* read).toBe(before);
    }).pipe(Effect.provide(env)),
);
