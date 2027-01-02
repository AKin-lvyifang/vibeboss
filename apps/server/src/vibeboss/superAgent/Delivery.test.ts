import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";

import * as Config from "../../config.ts";
import * as Delivery from "./Delivery.ts";
import * as Rules from "../RuleDelivery.ts";
import * as Identity from "./Identity.ts";
import * as Sync from "../SyncFiles.ts";
import { SUPER_AGENT_ROLE, SUPER_AGENT_REMINDER, TASK_CARD_FALLBACK } from "./SuperAgentText.ts";

const env = Config.layerTest(".", { prefix: "super-delivery-" }).pipe(
  Layer.provideMerge(NodeServices.layer),
);
const day = 86400000;
const data: Parameters<typeof Delivery.pack>[0] = {
  chapters: {
    about: [{ id: "a", text: "喜欢简明" }],
    manner: [{ id: "b", text: "先说结论" }],
    story: Array.from({ length: 6 }, (_, i) => ({ id: "s" + i, text: "经历" + i })),
  },
  common: "通用要求",
  about: "- 喜欢简明",
  files: false,
  toolsMissing: false,
  now: 20 * day,
  projects: ["recent", "busy", "old", "changed"].map((id) => ({
    id,
    title: "项目" + id,
    purpose: "做" + id,
    recentTitle: "活动" + id,
    lastActivityAt: id === "recent" ? 8 * day : 0,
  })),
  cards: [
    {
      projectId: ProjectId.make("busy"),
      number: 1,
      title: "开工",
      status: "running",
      updatedAt: "1970-01-01T00:00:00.000Z",
    },
    {
      projectId: ProjectId.make("changed"),
      number: 2,
      title: "完成",
      status: "done",
      updatedAt: "1970-01-10T00:00:00.000Z",
    },
  ],
};
it("includes recent work and only active decisions, dropping details before whole cards", () => {
  const latestDecisions = [
    { id: "d4", text: "绿色" },
    { id: "d3", text: "小号" },
    { id: "d2", text: "居中" },
  ];
  const running = { ...data.cards[0]!, decisionCount: 4, latestDecisions };
  const archive = {
    months: [{ month: "2026-12", count: 1 }],
    cards: [
      { number: 2, projectTitle: "Project", title: "发布", finishedAt: "2026-12-01T10:00:00.000Z" },
    ],
  };
  const result = Delivery.pack({
    ...data,
    archive,
    cards: [running, { ...data.cards[1]!, latestDecisions: [{ id: "d1", text: "完成卡的决定" }] }],
  });
  expect(result.sections.cards).toContain("d4 绿色");
  expect(result.sections.cards).toContain("共 4 条");
  expect(result.sections.cards).not.toContain("完成卡的决定");
  expect(result.sections.story).toContain("2026-12 1 件");
  expect(result.sections.story).toContain("#2 Project 发布");
  expect(result.sections.story).not.toContain("经历1");
  expect(result.sections.story).toContain("经历2");
  const cards = Array.from({ length: 10 }, (_, i) => ({
    ...running,
    number: i + 1,
    latestDecisions: [
      { id: "d1", text: "绿".repeat(300) },
      { id: "d2", text: "蓝".repeat(300) },
    ],
  }));
  const short = Delivery.pack({ ...data, cards }).sections.cards;
  expect(short).not.toContain("定过的事");
  expect(short).toContain("#10 ");
  const limited = Delivery.pack({
    ...data,
    cards: Array.from({ length: 40 }, () => ({ ...running, title: "题".repeat(260) })),
  }).sections.cards;
  expect(limited.length).toBeLessThanOrEqual(4000);
  expect(limited.endsWith("[执行中]")).toBe(true);
});

const target = {
  attemptId: "a",
  providerThreadId: "pt",
  nativeThreadId: "n",
  compactionId: null,
  resetRunId: null,
  runId: "r",
};
const to = { threadId: Identity.threadId, providerThreadId: "pt", instanceId: "codex" };
it.effect(
  "only sends changed sections after actual delivery, retries on failure and rebuilds on compact, reset and driver switch",
  () =>
    Effect.gen(function* () {
      const pack = Delivery.pack(data);
      const send = () => Rules.prepare(pack, to, target, false);
      expect((yield* Rules.prepare({ ...pack, steer: true }, to, target, false))?.note).toBe(
        SUPER_AGENT_REMINDER,
      );
      const first = (yield* send())!;
      const text = first.note;
      const order = [
        SUPER_AGENT_ROLE,
        "先说结论",
        "通用要求",
        "喜欢简明",
        "经历1",
        "项目recent",
        "#1",
        "开工",
        SUPER_AGENT_REMINDER,
      ].map((s) => text.indexOf(s));
      expect(order.every((pos, i) => pos >= 0 && (!i || pos > order[i - 1]!))).toBe(true);
      expect(text).toContain("项目busy");
      expect(text).toContain("项目changed");
      expect(text).not.toContain("项目old");
      expect(text).not.toContain("经历0");
      expect(text).toContain("另有 1 个没列");
      expect(text).not.toContain("#2");
      expect(text).not.toContain(TASK_CARD_FALLBACK);
      expect((yield* send())?.note).toBe(text);
      yield* first.accepted;
      expect((yield* send())?.note).toBe(SUPER_AGENT_REMINDER);
      const delta = (yield* Rules.prepare(
        Delivery.pack({ ...data, common: "变了" }),
        to,
        target,
        false,
      ))!;
      expect(delta.note).toContain("变了");
      expect(delta.note).not.toContain("经历1");
      yield* delta.accepted;
      for (const session of [
        { ...target, compactionId: "compact" },
        { ...target, resetRunId: "reset" },
        { ...target, nativeThreadId: "other" },
      ]) {
        expect((yield* Rules.prepare(pack, to, session, false))?.note).toContain(SUPER_AGENT_ROLE);
      }
      expect(
        (yield* Rules.prepare(pack, { ...to, instanceId: "claude" }, target, false))?.note,
      ).toContain(SUPER_AGENT_ROLE);
      yield* delta.dropped;
      expect((yield* send())?.note).toBe(text);
    }).pipe(Effect.provide(env)),
);
it.effect(
  "includes memory ids without repeating the global rule files and limits history to twenty user and assistant messages",
  () =>
    Effect.gen(function* () {
      const recent = Array.from({ length: 24 }, (_, i) => "旧话" + i + "。");
      const pack = Delivery.pack({ ...data, files: true, toolsMissing: true, recent });
      const text = (yield* Rules.prepare(pack, to, target, false))!.note;
      expect(text).not.toContain("喜欢简明");
      expect(text).not.toContain("通用要求");
      expect(text).toContain("编号 a");
      expect(text).toContain("编号 b");
      expect(text).toContain(TASK_CARD_FALLBACK);
      expect(text).not.toContain("旧话3。");
      expect(text).toContain("旧话4。");
      expect(text).toContain("旧话23。");
    }).pipe(Effect.provide(env)),
);
it.effect("omits the dedicated project from pairing and refuses a pre-existing pair", () =>
  Effect.gen(function* () {
    const id = Identity.projectId;
    const project = { id, title: "Hidden", workspaceRoot: yield* Identity.root };
    const files = yield* Sync.makeFiles(EnvironmentId.make("host"), {
      listPage: () =>
        Effect.succeed({
          projects: [project, { ...project, id: ProjectId.make("other") }],
          nextCursor: null,
        }),
      getById: () => Effect.succeedSome(project),
    } as unknown as Sync.ProjectSource);
    expect((yield* files.list).map((p) => p.projectId)).toEqual(["other"]);
    expect(yield* Effect.flip(files.root(id))).toMatchObject({ reason: "invalid_scope" });
  }).pipe(Effect.provide(env)),
);
it("never resets steering, respects successful compaction and differentiates a clear from an automatic fresh session", () => {
  const base = {
    steering: false,
    hostChanged: false,
    age: day * 2,
    compacts: true,
    chars: 300,
    usage: { usedTokens: 60, maxTokens: 100 },
  };
  expect(Delivery.needsFresh(base)).toBe(false);
  expect(Delivery.needsFresh({ ...base, compacts: false })).toBe(true);
  expect(Delivery.needsFresh({ ...base, hostChanged: true })).toBe(true);
  expect(Delivery.needsFresh({ ...base, usage: { usedTokens: 61, maxTokens: 100 } })).toBe(true);
  expect(Delivery.needsFresh({ ...base, usage: null, chars: 400001 })).toBe(true);
  expect(Delivery.needsFresh({ ...base, steering: true, hostChanged: true })).toBe(false);
});

it("separates the project purpose from its latest activity even without a description", () => {
  const { sections } = Delivery.pack({
    ...data,
    projects: data.projects.map((p) => (p.id === "busy" ? { ...p, purpose: "" } : p)),
  });
  expect(sections.projects).toContain("项目recent（recent） 做recent。最近在做：活动recent");
  expect(sections.projects).toContain("项目busy（busy） 最近在做：活动busy");
});
it("uses the Chinese task card labels including the running activity", () => {
  const cards = [
    ["idea", undefined, "想法"],
    ["draft", undefined, "未派出"],
    ["running", undefined, "执行中"],
    ["running", "reworking", "返工中"],
    ["running", "resolving", "解决冲突中"],
    ["running", "merging", "合并中"],
    ["confirm", undefined, "待确认"],
    ["approve", undefined, "待批准"],
    ["error", undefined, "有异常"],
    ["conflict", undefined, "有冲突"],
    ["check", undefined, "待验收"],
    ["waiting", undefined, "等待中"],
  ] as const;
  const text = Delivery.pack({
    ...data,
    cards: cards.map(([status, activity], index) => ({
      ...data.cards[0]!,
      number: index + 1,
      status,
      ...(activity ? { activity } : {}),
    })),
  }).sections.cards;
  cards.forEach(([, , label], index) =>
    expect(text).toContain("#" + (index + 1) + " 项目busy 开工 [" + label + "]"),
  );
});
