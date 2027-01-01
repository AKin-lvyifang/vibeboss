import { expect, it } from "@effect/vitest";
import { CommandId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { TextGenerationError } from "@t3tools/contracts/git";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  NEW_SUPER_AGENT_SETUP,
  SUPER_AGENT_METHODS as M,
  type SuperAgentSetup,
} from "@t3tools/contracts/vibebossSuperAgent";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import {
  makeMcpTestBaseLayer,
  makeScriptedProviderAdapter,
} from "../../../testkit/McpToolkitSupport.ts";
import { CodexProviderCapabilities } from "../../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as Adapters from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import {
  TextGeneration,
  type TranscriptionPostProcessingInput,
} from "../../textGeneration/TextGeneration.ts";
import * as Taste from "../TasteStore.ts";
import * as Rules from "../VibeBoss.ts";
import { ensureVibeBossSchema } from "../VibeBossSchema.ts";
import * as Cards from "../taskCards/TaskCards.ts";
import * as Host from "./Host.ts";

const instanceId = ProviderInstanceId.make("codex");
const env = makeMcpTestBaseLayer({
  prefix: "super-setup-",
  settings: { tasteMemoryEnabled: true },
  adapterRegistry: Adapters.layerFromAdapters([
    makeScriptedProviderAdapter({
      instanceId,
      driver: ProviderDriverKind.make("codex"),
      model: "mini",
      cwd: ".",
      capabilities: CodexProviderCapabilities,
      turns: [],
    }),
  ]),
});
const answer = (transcription: string) => Effect.succeed({ transcription });
const manner = "## 怎么汇报\n- 我**先报结论**。\n- 我用表格。";
const story = "**周刊上线**：weekly 已发布。";
/** Both parts are written at the same time, so a fake model answers by what it was asked. */
const asksForStory = (input: { prompt: string }) => input.prompt.includes("一起做成");
const resetsAt = "2099-01-01T00:00:00.000Z";
const failure = Effect.fail(
  new TextGenerationError({
    operation: "generateTranscriptionPostProcessing",
    detail: "unavailable test generation",
  }),
);
const fixture = Effect.fn("Setup.fixture")(function* (personal = "", common = "") {
  yield* ensureVibeBossSchema();
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Rules.resolvePaths;
  const config = yield* Rules.readConfig();
  yield* fs.writeFileString(
    paths.configPath,
    JSON.stringify({
      ...config,
      sharedRules: personal,
      commonRules: common,
      leadRules: "private lead",
      perAgent: { codex: "private declaration" },
    }),
  );
  const controls = {
    available: true,
    exhausted: false,
    generate: ((input) =>
      answer(
        asksForStory(input) ? "- " + story : manner,
      )) as TextGeneration["Service"]["generateTranscriptionPostProcessing"],
  };
  const prompts: TranscriptionPostProcessingInput[] = [];
  const install = Effect.gen(function* () {
    const cards = yield* Cards.make();
    const host = yield* Host.make(cards).pipe(
      Effect.provideService(ProviderRegistry, {
        getProviders: Effect.sync(() =>
          controls.available
            ? [
                {
                  driver: "codex",
                  instanceId,
                  displayName: "Test agent",
                  enabled: true,
                  installed: true,
                  models: [{ slug: "mini" }],
                  usageLimits: {
                    windows: [
                      { id: "five_hour", usedPercent: controls.exhausted ? 100 : 10, resetsAt },
                    ],
                  },
                },
              ]
            : [],
        ),
      } as unknown as ProviderRegistry["Service"]),
      Effect.provideService(TextGeneration, {
        generateTranscriptionPostProcessing: (input: TranscriptionPostProcessingInput) => {
          prompts.push(input);
          return controls.generate(input);
        },
      } as TextGeneration["Service"]),
    );
    const handlers = cards.agent.handlers;
    const setup = handlers[M.vibebossSuperAgentSetup];
    const start = () => setup({ action: "start" });
    const finished = handlers[M.vibebossSuperAgentSubscribe]().pipe(
      Stream.filter((s) => s.setup?.phase === "done" || s.setup?.phase === "failed"),
      Stream.runHead,
      Effect.map((s) => Option.getOrThrow(s).setup!),
    );
    return {
      agent: cards.agent,
      host,
      handlers,
      start,
      finished,
      enter: () => setup({ action: "enter" }),
    };
  });
  const first = yield* install;
  yield* first.handlers[M.vibebossSuperAgentOpen]();
  const projects = yield* ProjectService;
  const project = Effect.fn("Setup.project")(function* (
    title: string,
    current: string,
    archived = false,
    task = "",
  ) {
    const workspaceRoot = paths.dir + "/projects/" + title;
    const folder = workspaceRoot + "/.vibeboss-memory";
    yield* fs.makeDirectory(folder + "/tasks", { recursive: true });
    yield* fs.writeFileString(folder + "/current.md", current);
    if (task)
      yield* fs.writeFileString(
        folder + "/tasks/check.md",
        "# Check\n进度：进行中｜" + task + "\n\nprivate task body",
      );
    const projectId = ProjectId.make(title);
    yield* projects.bootstrap({
      projectId,
      title,
      workspaceRoot,
      commandId: CommandId.make("new-" + title),
    });
    if (archived)
      yield* projects.update({
        projectId,
        archived: true,
        commandId: CommandId.make("hide-" + title),
      });
  });
  const lesson = Effect.fn("Setup.lesson")(function* (
    title: string,
    checked = 1,
    supersededBy?: string,
  ) {
    const entry = yield* Taste.newEntry({
      scene: "doc",
      title,
      want: "报告",
      avoid: "重复",
      recallWhen: "写总结",
    });
    yield* sql`INSERT INTO vibeboss_taste_entries(id,body,scene_checked) VALUES(${entry.id},${JSON.stringify({ ...entry, supersededBy })},${checked})`;
  });
  return { ...first, install, project, lesson, controls, prompts, fs, sql };
});

it.effect(
  "only the chosen sources reach the model, with host-wide progress, one run and checked references",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture("# 关于我\n- 中文\n\n* 直接\n简短", "# 说明\n先问\n");
      expect((yield* f.agent.state).setup).toEqual(NEW_SUPER_AGENT_SETUP);
      yield* f.sql`UPDATE vibeboss_super_agent SET body=json_remove(body,'$.setup')`;
      expect((yield* f.agent.state).setup).toEqual(NEW_SUPER_AGENT_SETUP);
      yield* f.lesson("active");
      yield* f.lesson("unclassified", 0);
      yield* f.lesson("superseded", 1, "new");
      yield* f.project("weekly", "已发布", false, "已校对");
      yield* f.project("archived", "archived material", true);
      yield* f.project("empty", "# 现状\n");
      yield* f.host.profile.write({ path: "current.md", content: "private self" });
      const gate = yield* Deferred.make<void>();
      f.controls.generate = (input) =>
        Deferred.await(gate).pipe(
          Effect.andThen(
            answer(
              asksForStory(input)
                ? "好的\n" + Array.from({ length: 6 }, (_, i) => `- ${story}${i}`).join("\n")
                : "```markdown\n" + manner + "\n```",
            ),
          ),
        );
      const ready = yield* Deferred.make<void>();
      const progress: number[] = [];
      const subscriber = yield* f.handlers[M.vibebossSuperAgentSubscribe]().pipe(
        Stream.tap((s) =>
          Effect.gen(function* () {
            progress.push(s.setup!.finished.length);
            yield* Deferred.succeed(ready, undefined);
          }),
        ),
        Stream.filter((s) => s.setup?.phase === "done" || s.setup?.phase === "failed"),
        Stream.runHead,
        Effect.forkChild,
      );
      yield* Deferred.await(ready);
      const both = yield* Effect.all([Effect.scoped(f.start()), Effect.scoped(f.start())], {
        concurrency: 2,
      });
      expect(both.map((s) => s.setup?.phase)).toEqual(["running", "running"]);
      yield* Deferred.succeed(gate, undefined);
      const state = Option.getOrThrow(yield* Fiber.join(subscriber)).setup!;
      expect([...new Set(progress)]).toEqual([0, 1, 2, 3, 4, 5]);
      expect(state.phase).toBe("done");
      expect(state.entered).toBe(false);
      expect(state.finished.map((s) => [s.step, s.count])).toEqual([
        ["personal", 3],
        ["rules", 1],
        ["lessons", 1],
        ["projects", 1],
        ["saving", undefined],
      ]);
      expect(state.notes.filter((n) => n.chapter === "manner")).toEqual([
        { chapter: "manner", text: manner },
      ]);
      expect(state.notes.filter((n) => n.chapter === "story").map((n) => n.text)).toEqual(
        Array.from({ length: 5 }, (_, i) => story + i),
      );
      expect(f.prompts).toHaveLength(2);
      const [forStory, forManner] = [
        f.prompts.find(asksForStory)!,
        f.prompts.find((p) => !asksForStory(p))!,
      ];
      expect(f.prompts[0]!.modelSelection).toEqual({ instanceId, model: "mini" });
      for (const s of ["中文", "简短", "先问", "active"]) expect(forManner.prompt).toContain(s);
      for (const s of ["已发布", "已校对"]) expect(forStory.prompt).toContain(s);
      expect(f.prompts.map((p) => p.prompt).join("")).not.toMatch(
        /unclassified|superseded|private |archived material/u,
      );
      const profile = yield* f.host.profile.get;
      expect(profile.chapters.manner.map((p) => [p.group, p.text])).toEqual([
        [undefined, "private self"],
        ["怎么汇报", "我**先报结论**。"],
        ["怎么汇报", "我用表格。"],
      ]);
      expect(profile.chapters.story).toHaveLength(5);
      expect(profile.chapters.story[0]?.card).toBeUndefined();
      expect((yield* f.enter()).setup?.entered).toBe(true);
      expect((yield* f.start()).setup?.entered).toBe(true);
      expect(f.prompts).toHaveLength(2);
    }).pipe(Effect.scoped, Effect.provide(env)),
);

it.effect(
  "empty sources and disabled pitfall memory finish without a generation or a memory file",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      yield* f.lesson("disabled");
      yield* (yield* ServerSettingsService).updateSettings({ tasteMemoryEnabled: false });
      yield* f.start();
      const done = yield* f.finished;
      expect(done.phase).toBe("done");
      expect(done.finished.slice(0, 4).map((s) => s.count)).toEqual([0, 0, 0, 0]);
      expect(done.notes).toEqual([]);
      expect(f.prompts).toHaveLength(0);
      for (const path of ["current.md", "decisions.md"])
        expect(yield* f.fs.exists(f.host.root + "/.vibeboss-memory/" + path)).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(env)),
);

it.effect("bounds the whole project input and gives each nonempty project room", () =>
  Effect.gen(function* () {
    const f = yield* fixture();
    for (let i = 0; i < 8; i++)
      yield* f.project("site" + i, String(i).repeat(6000), false, "文".repeat(300));
    yield* f.start();
    expect((yield* f.finished).finished[3]?.count).toBe(8);
    expect(f.prompts).toHaveLength(1);
    const prompt = f.prompts[0]!.prompt;
    for (let i = 0; i < 8; i++) expect(prompt).toContain("site" + i);
    expect(prompt).not.toContain("文".repeat(81));
    const material = prompt.split("\n").find((line) => line.startsWith("[{"))!;
    const sizes = (JSON.parse(material) as Array<{ source: string; text: string }>).map(
      (m) => Array.from(m.source + m.text).length,
    );
    expect(sizes.every((n) => n > 3600 && n <= 3750)).toBe(true);
    expect(sizes.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(30000);
    expect(prompt).not.toContain("private task body");
  }).pipe(Effect.scoped, Effect.provide(env)),
);

it.effect(
  "resumes at the failed call after entering or restarting and never accepts malformed output",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture("简短");
      yield* f.project("weekly", "已发布");
      f.controls.generate = (input) => answer(asksForStory(input) ? "没有按格式回答" : manner);
      yield* f.start();
      const failed = yield* f.finished;
      expect(failed.failure).toEqual({ reason: "failed" });
      expect(failed.finished.at(-1)?.step).toBe("projects");
      expect(failed.notes).toEqual([{ chapter: "manner", text: manner }]);
      expect((yield* f.enter()).setup).toMatchObject({ phase: "failed", entered: true });
      const resumed = yield* f.install;
      expect((yield* resumed.agent.state).setup?.entered).toBe(true);
      f.controls.generate = () => answer("- " + story);
      expect((yield* resumed.start()).setup).toMatchObject({ phase: "running", entered: false });
      expect((yield* resumed.finished).notes.map((n) => n.text)).toEqual([manner, story]);
      expect(f.prompts).toHaveLength(3);
      expect(f.prompts[2]?.prompt).toBe(f.prompts.find(asksForStory)?.prompt);
    }).pipe(Effect.scoped, Effect.provide(env)),
);

it.effect("distinguishes no model, quota and a successful automatic fallback", () =>
  Effect.gen(function* () {
    const f = yield* fixture("简短");
    f.controls.available = false;
    yield* f.start();
    expect((yield* f.finished).failure).toEqual({ reason: "unavailable" });
    f.controls.available = true;
    f.controls.exhausted = true;
    f.controls.generate = () => failure;
    yield* f.start();
    expect((yield* f.finished).failure).toEqual({
      reason: "quota",
      provider: "Test agent",
      resetsAt,
    });
    f.controls.generate = () => answer(manner);
    yield* f.start();
    expect((yield* f.finished).phase).toBe("done");
    expect(f.prompts).toHaveLength(2);
  }).pipe(Effect.scoped, Effect.provide(env)),
);

it.effect(
  "retries saving after the first or both chapters without repeating a generation, write or undo",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      const profile = f.host.profile;
      const prior = "原".repeat(3988);
      yield* profile.write({ path: "current.md", content: prior });
      const notes: SuperAgentSetup["notes"] = [
        { chapter: "manner", text: "我先报结论。" },
        { chapter: "manner", text: "整条放不下的内容不能被截断。" },
        { chapter: "story", text: story },
      ];
      const retry = Effect.fn("Setup.retry")(function* (count: number) {
        yield* f.agent.update((s) => ({
          ...s,
          setup: {
            phase: "running",
            entered: false,
            finished: [
              { step: "personal" },
              { step: "rules" },
              { step: "lessons" },
              { step: "projects" },
            ],
            notes: notes.slice(0, count),
          },
        }));
        const next = yield* f.install;
        expect((yield* next.agent.state).setup).toMatchObject({
          phase: "failed",
          failure: { reason: "interrupted" },
        });
        yield* next.start();
        expect((yield* next.finished).phase).toBe("done");
      });
      yield* retry(2);
      yield* retry(3);
      yield* retry(3);
      const result = yield* profile.get;
      expect(result.chapters.manner.map((p) => p.text)).toEqual([prior, "我先报结论。"]);
      expect(result.chapters.story.map((p) => p.text)).toEqual([story]);
      const changes = yield* profile.history;
      expect(changes).toHaveLength(3);
      for (const change of changes.slice(0, 2))
        yield* profile.undo({
          changeId: change.id,
          expectedRevision: (yield* profile.get).revision,
        });
      yield* retry(3);
      expect((yield* profile.get).chapters.manner.map((p) => p.text)).toEqual([prior]);
      expect((yield* profile.get).chapters.story).toEqual([]);
      expect(f.prompts).toHaveLength(0);
    }).pipe(Effect.scoped, Effect.provide(env)),
);

it.effect("writes the first memory as headings and lists, and one undo takes all of it back", () =>
  Effect.gen(function* () {
    const f = yield* fixture("简短");
    yield* f.start();
    yield* f.finished;
    const { profile } = f.host;
    const file = f.host.root + "/.vibeboss-memory/current.md";
    expect(yield* f.fs.readFileString(file)).toBe(manner);
    const [change] = yield* profile.history;
    expect(change).toMatchObject({ after: manner, undoable: true });
    yield* profile.undo({
      changeId: change!.id,
      expectedRevision: (yield* profile.get).revision,
    });
    expect(yield* f.fs.readFileString(file)).toBe("");
  }).pipe(Effect.scoped, Effect.provide(env)),
);

it.effect("takes a plain answer that there is nothing to write", () =>
  Effect.gen(function* () {
    const f = yield* fixture("简短");
    f.controls.generate = () => answer("无");
    yield* f.start();
    expect(yield* f.finished).toMatchObject({ phase: "done", notes: [] });
  }).pipe(Effect.scoped, Effect.provide(env)),
);
