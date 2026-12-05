import { VibeBossError, type VibeBossTodayState } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { TodayPage } from "./TodayPage";

vi.mock("../../state/environments", () => ({ usePrimaryEnvironmentId: () => "local" }));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => vi.fn(async () => ({ _tag: "Success" })),
}));
vi.mock("../../state/vibeboss", () => ({
  vibeBossEnvironment: {
    today: () => today,
    todayInsights: () => null,
    todayMeetings: () => meetings,
    todayArchive: () => archive,
    todayModels: () => models,
    todayGroupReading: () => groupReading,
    todayAttention: () => attention,
  },
}));
const meetings = Atom.make(AsyncResult.success({ status: "ok", connected: true, meetings: [] }));
const archive = Atom.make(AsyncResult.success({ todos: [] }));
const readAttention = vi.fn(() =>
  AsyncResult.success({ nextSnoozeAt: null, attentionTodos: [] as Array<unknown> }),
);
let attention = Atom.make(() => readAttention());
const models = Atom.make(AsyncResult.success({ models: [] }));
const groupReading = Atom.make(
  AsyncResult.success({
    window: { start: "2026-12-04T00:00:00Z", end: "2026-12-05T00:00:00Z" },
    judgedAt: "2026-12-05T00:00:00Z",
    alwaysReadMessages: 12,
    quietGroups: 0,
    groups: [
      { chatId: "c1", name: "二手交易群", messageCount: 3, kind: "skipOther", reason: null },
    ],
  }),
);

const detail = "待办存档格式不完整，已保留原文件 /tmp/today-page-test/today.json";
const loaded: VibeBossTodayState = {
  model: null,
  modelFallback: null,
  hasCustomGoals: false,
  groupSummary: null,
  todos: [],
  projects: [],
  goals: "",
  goalsUpdatedAt: null,
  goalsUpdatedBy: null,
  running: null,
  lastRun: null,
  schedule: { enabled: true, days: "daily", times: ["09:00"] },
  agent: { added: true, installed: true, signedIn: true },
  reminders: "ok",
};
const read = vi.fn<() => AsyncResult.AsyncResult<VibeBossTodayState, VibeBossError>>();
let today = Atom.make(() => read());

it("shows the store error and file path, then reloads Today on retry", async () => {
  read.mockReturnValue(AsyncResult.fail(new VibeBossError({ detail })));
  await using screen = await render(<TodayPage />, { locale: "zh" });
  await expect.element(screen.getByRole("alert")).toHaveTextContent(detail);
  await expect.element(screen.getByRole("status")).not.toBeInTheDocument();
  read.mockReturnValue(AsyncResult.success(loaded));
  await screen.getByRole("button", { name: "重试" }).click();
  await expect.element(screen.getByText("这天没有会议。")).toBeVisible();
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
});

it("keeps one side panel open at a time and returns from goals to the group list", async () => {
  // A fresh atom: the registry keeps the previous test's Today otherwise.
  today = Atom.make(() => read());
  read.mockReturnValue(
    AsyncResult.success({
      ...loaded,
      hasCustomGoals: true,
      goals: "## 现在的重点\nPC Agent\n",
      groupSummary: { read: 0, skipped: 1, updatedAt: "2026-12-05T00:00:00Z" },
    }),
  );
  await using screen = await render(<TodayPage />, { locale: "zh" });
  await screen.getByRole("button", { name: "待办" }).click();
  await screen.getByRole("button", { name: "每天 09:00 · 自动" }).click();
  await expect.element(screen.getByRole("heading", { name: "提取设置" })).toBeVisible();

  await screen.getByRole("button", { name: "读 0 个群 · 不读 1" }).click();
  await expect.element(screen.getByRole("heading", { name: "读哪些群" })).toBeVisible();
  await expect.element(screen.getByRole("heading", { name: "提取设置" })).not.toBeInTheDocument();
  await expect.element(screen.getByText("二手交易群")).toBeVisible();

  await screen.getByRole("button", { name: "去修改" }).click();
  await expect.element(screen.getByRole("heading", { name: "目标与原则" })).toBeVisible();
  await expect.element(screen.getByRole("heading", { name: "读哪些群" })).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "返回读哪些群" }).click();
  await expect.element(screen.getByRole("heading", { name: "读哪些群" })).toBeVisible();

  await screen.getByRole("button", { name: "去修改" }).click();
  await screen.getByRole("textbox", { name: "现在的重点" }).fill("预订管理一期");
  await screen.getByRole("button", { name: "保存" }).click();
  await expect.element(screen.getByRole("heading", { name: "读哪些群" })).toBeVisible();
  await expect.element(screen.getByText("二手交易群")).toBeVisible();

  await screen.getByRole("button", { name: "目标与原则" }).click();
  await expect
    .element(screen.getByRole("button", { name: "返回读哪些群" }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByRole("heading", { name: "读哪些群" })).not.toBeInTheDocument();
});

it("says how many messages the last extraction read", async () => {
  today = Atom.make(() => read());
  const lastRun = { at: "2026-12-05T08:31:00", added: 6, messages: 1315, gaps: [], error: null };
  read.mockReturnValue(AsyncResult.success({ ...loaded, lastRun }));
  await using screen = await render(<TodayPage />, { locale: "zh" });
  await screen.getByRole("button", { name: "待办" }).click();
  await expect.element(screen.getByText("新增 6 · 读了 1315 条 · 12-05 08:31")).toBeVisible();

  today = Atom.make(() => read());
  read.mockReturnValue(AsyncResult.success({ ...loaded, lastRun: { ...lastRun, updated: 2 } }));
  await using again = await render(<TodayPage />, { locale: "zh" });
  await again.getByRole("button", { name: "待办" }).click();
  await expect
    .element(again.getByText("新增 6 · 更新 2 · 读了 1315 条 · 12-05 08:31"))
    .toBeVisible();
});

it("pins the do-now list above the groups without listing it twice, and sums up the run", async () => {
  today = Atom.make(() => read());
  attention = Atom.make(() => readAttention());
  const base = loaded.todos[0];
  const todo = (id: string, patch: object) => ({
    ...base,
    id,
    title: id,
    project: "商服产品",
    tier: "hi" as const,
    due: null,
    people: [],
    done: false,
    createdAt: "2026-12-05T08:00:00",
    source: "lark" as const,
    why: "",
    background: "",
    asks: [],
    waiting: "",
    chat: "",
    messages: [],
    ...patch,
  });
  read.mockReturnValue(
    AsyncResult.success({
      ...loaded,
      todos: [
        todo("回复施雨纯", {}),
        todo("写发版说明", { tier: "mid" }),
        todo("给 Bonnie 排时间", { tier: "mid", shelvedAt: "2026-12-05T09:00:00" }),
      ],
      lastRun: {
        at: "2026-12-05T08:31:00",
        added: 1,
        autoDone: 3,
        shelved: 1,
        messages: 36,
        gaps: [],
        error: null,
      },
    }),
  );
  readAttention.mockReturnValue(
    AsyncResult.success({
      nextSnoozeAt: null,
      attentionTodos: [
        {
          todoId: "回复施雨纯",
          title: "回复施雨纯",
          project: "商服产品",
          reasons: [{ kind: "awaitingReply", who: "施雨纯", count: 2, since: "12-04 10:00" }],
          snooze: "tomorrow",
        },
      ],
    }),
  );
  await using screen = await render(<TodayPage initialTab="todos" />, { locale: "zh" });
  await expect.element(screen.getByRole("heading", { name: "现在该做" })).toBeVisible();
  await expect.element(screen.getByText("施雨纯问了 2 遍")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "明天再提" })).toBeVisible();
  await expect.element(screen.getByText("回复施雨纯", { exact: true })).toBeVisible();
  expect(screen.getByText("回复施雨纯", { exact: true }).elements()).toHaveLength(1);
  await expect.element(screen.getByRole("button", { name: /^待办/ })).toHaveTextContent("待办2");
  await expect
    .element(screen.getByText("读了 36 条：自动完成 3 件，搁置 1 件，新增 1 件"))
    .toBeVisible();
  await screen.getByRole("button", { name: "核对" }).click();
  await expect.element(screen.getByText("给 Bonnie 排时间")).toBeVisible();
});
