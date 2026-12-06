import {
  EnvironmentId,
  VibeBossError,
  type VibeBossTodayGroupReading,
  type VibeBossTodayModels,
  type VibeBossTodayState,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ExtractScheduleButton } from "./TodayExtractSchedule";
import { GroupReadingButton, GroupReadingPanel } from "./TodayGroups";
import { TodayModelRow } from "./TodayModel";

const { save } = vi.hoisted(() => ({ save: vi.fn() }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => save }));
vi.mock("../../state/vibeboss", () => ({
  vibeBossEnvironment: {
    todayGroupReading: () => atoms.groups,
    todayModels: () => atoms.models,
    setTodayModel: vi.fn(),
  },
}));

const readGroups = vi.fn<() => AsyncResult.AsyncResult<VibeBossTodayGroupReading, VibeBossError>>();
const readModels = vi.fn<() => AsyncResult.AsyncResult<VibeBossTodayModels, VibeBossError>>();
// Fresh atoms per test: the registry would otherwise keep the last test's answer.
const fresh = () => ({
  groups: Atom.make(() => readGroups()),
  models: Atom.make(() => readModels()),
});
let atoms = fresh();

const environmentId = EnvironmentId.make("local");
const state: VibeBossTodayState = {
  model: null,
  modelFallback: null,
  hasCustomGoals: true,
  groupSummary: { read: 3, skipped: 2, updatedAt: "2026-12-05T00:31:00.000Z" },
  todos: [],
  projects: [],
  goals: "",
  goalsUpdatedAt: null,
  goalsUpdatedBy: null,
  running: null,
  lastRun: null,
  schedule: { enabled: true, days: "daily", times: ["08:30"] },
  agent: { added: true, installed: true, signedIn: true },
  reminders: "ok",
};
const reading: VibeBossTodayGroupReading = {
  window: { start: "2026-12-03T00:25:00.000Z", end: "2026-12-05T02:46:00.000Z" },
  judgedAt: "2026-12-05T00:31:00.000Z",
  alwaysReadMessages: 1008,
  quietGroups: 14,
  groups: [
    {
      chatId: "c1",
      name: "二手交易群",
      messageCount: null,
      kind: "skipOther",
      reason: "在买卖闲置",
    },
    { chatId: "c2", name: "新群", messageCount: 0, kind: "pending", reason: null },
    { chatId: "c3", name: "游游查", messageCount: 55, kind: "skipWork", reason: "线上排查" },
    { chatId: "c4", name: "拿不准的群", messageCount: 9, kind: "uncertain", reason: "消息太少" },
    { chatId: "c5", name: "预定管理核心讨论小群", messageCount: 56, kind: "read", reason: "一期" },
  ],
};

/** Each test starts from clean mocks, atoms and storage. */
function reset() {
  save.mockReset();
  save.mockResolvedValue(AsyncResult.success(state));
  readGroups.mockReset();
  readModels.mockReset();
  atoms = fresh();
  localStorage.clear();
}

const panel = (props: Partial<Parameters<typeof GroupReadingPanel>[0]> = {}) => (
  <GroupReadingPanel
    environmentId={environmentId}
    state={state}
    onOpenGoals={vi.fn()}
    onClose={vi.fn()}
    {...props}
  />
);

it("labels the toolbar entries with the model and the group counts", async () => {
  reset();
  await using screen = await render(
    <>
      <ExtractScheduleButton schedule={state.schedule} model={null} onClick={vi.fn()} />
      <ExtractScheduleButton
        schedule={state.schedule}
        model={{ id: "3", name: "GLM 5.4" }}
        onClick={vi.fn()}
      />
      <GroupReadingButton summary={null} onClick={vi.fn()} />
      <GroupReadingButton summary={state.groupSummary} onClick={vi.fn()} />
    </>,
    { locale: "zh" },
  );
  await expect.element(screen.getByRole("button", { name: "每天 08:30 · 自动" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "每天 08:30 · GLM 5.4" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "读哪些群" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "读 3 个群 · 不读 2" })).toBeVisible();
});

it("lists skipped groups first, then the read ones with unsure and pending last", async () => {
  reset();
  readGroups.mockReturnValue(AsyncResult.success(reading));
  await using screen = await render(panel(), { locale: "zh" });
  await expect.element(screen.getByText("私聊和 @我的消息")).toBeVisible();
  await expect.element(screen.getByText("1008")).toBeVisible();
  await expect.element(screen.getByText("不读 · 2 个群")).toBeVisible();
  await expect.element(screen.getByText("本轮 55 条")).not.toBeInTheDocument();
  await expect.element(screen.getByText("0", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("本轮 65 条")).toBeVisible();
  await expect.element(screen.getByText("还没判断，先读着")).toBeVisible();
  await expect
    .element(screen.getByText("另有 14 个置顶群还没判断过，有消息时再判断"))
    .toBeVisible();
  const text = screen.container.textContent ?? "";
  const order = ["游游查", "二手交易群", "预定管理核心讨论小群", "拿不准的群", "新群"].map((name) =>
    text.indexOf(name),
  );
  expect(order).toEqual(order.toSorted((a, b) => a - b));

  await screen.getByRole("button", { name: "在读 · 3 个群" }).click();
  await expect.element(screen.getByText("预定管理核心讨论小群")).not.toBeInTheDocument();
});

it("reads the list again when a new judgment lands while open", async () => {
  reset();
  readGroups.mockReturnValue(AsyncResult.success(reading));
  await using screen = await render(panel(), { locale: "zh" });
  await expect.element(screen.getByText("二手交易群")).toBeVisible();
  const calls = readGroups.mock.calls.length;
  await screen.rerender(panel());
  expect(readGroups.mock.calls.length).toBe(calls);
  readGroups.mockReturnValue(
    AsyncResult.success({ ...reading, groups: [{ ...reading.groups[0]!, name: "改名的群" }] }),
  );
  await screen.rerender(
    panel({
      state: { ...state, groupSummary: { read: 0, skipped: 1, updatedAt: "2026-12-05T08:00:00Z" } },
    }),
  );
  await expect.element(screen.getByText("改名的群")).toBeVisible();
});

it("asks for a focus instead of listing when no goals are written", async () => {
  reset();
  const onOpenGoals = vi.fn();
  readGroups.mockReturnValue(AsyncResult.success(reading));
  await using screen = await render(
    panel({ state: { ...state, hasCustomGoals: false }, onOpenGoals }),
    { locale: "zh" },
  );
  await expect.element(screen.getByText("还没写现在的重点，所以置顶的群都在读")).toBeVisible();
  await expect.element(screen.getByText("二手交易群")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "去写重点" }).click();
  expect(onOpenGoals).toHaveBeenCalledOnce();
});

it("says the list comes after the next extraction when nothing was read yet", async () => {
  reset();
  readGroups.mockReturnValue(
    AsyncResult.success({
      window: null,
      judgedAt: null,
      alwaysReadMessages: 0,
      quietGroups: null,
      groups: [],
    }),
  );
  await using screen = await render(panel(), { locale: "zh" });
  await expect.element(screen.getByText("下次提取后这里会列出读了哪些群")).toBeVisible();
});

it("opens goals from the edit link", async () => {
  reset();
  const onOpenGoals = vi.fn();
  readGroups.mockReturnValue(AsyncResult.success(reading));
  await using screen = await render(panel({ onOpenGoals }), { locale: "zh" });
  await screen.getByRole("button", { name: "去修改" }).click();
  expect(onOpenGoals).toHaveBeenCalledOnce();
});

const modelRow = (next: VibeBossTodayState = state) => (
  <TodayModelRow environmentId={environmentId} state={next} onSaved={vi.fn()} />
);

it("puts Auto first and saves the chosen model, Auto as null", async () => {
  reset();
  readModels.mockReturnValue(
    AsyncResult.success({
      models: [
        { id: "3", name: "GLM 5.4" },
        { id: "7", name: "Kimi K3" },
      ],
    }),
  );
  await using screen = await render(modelRow(), { locale: "zh" });
  await expect.element(screen.getByText("待办和洞察共用")).toBeVisible();
  await screen.getByRole("combobox", { name: "模型" }).click();
  const options = page.getByRole("option");
  await expect.element(options.first()).toHaveTextContent("自动");
  await page.getByRole("option", { name: "Kimi K3" }).click();
  expect(save).toHaveBeenCalledWith({
    environmentId,
    input: { model: { id: "7", name: "Kimi K3" } },
  });

  await screen.rerender(modelRow({ ...state, model: { id: "7", name: "Kimi K3" } }));
  await screen.getByRole("combobox", { name: "模型" }).click();
  await page.getByRole("option", { name: "自动" }).click();
  expect(save).toHaveBeenLastCalledWith({ environmentId, input: { model: null } });
});

it("offers only Auto when the model list cannot be read", async () => {
  reset();
  readModels.mockReturnValue(AsyncResult.fail(new VibeBossError({ detail: "offline" })));
  await using screen = await render(modelRow(), { locale: "zh" });
  await screen.getByRole("combobox", { name: "模型" }).click();
  await expect.element(page.getByRole("option")).toHaveTextContent("自动");
});

it("tells once that the chosen model fell back to Auto", async () => {
  reset();
  readModels.mockReturnValue(AsyncResult.success({ models: [] }));
  const fellBack = {
    ...state,
    modelFallback: { at: "2026-12-05T09:00:00Z", previousName: "GLM 5.4" },
  };
  const first = await render(modelRow(fellBack), { locale: "zh" });
  await expect.element(first.getByText("原来选的 GLM 5.4 现在用不了，已改回自动")).toBeVisible();
  await first[Symbol.asyncDispose]();
  await using again = await render(modelRow(fellBack), { locale: "zh" });
  await expect.element(again.getByText("待办和洞察共用")).toBeVisible();
  await expect
    .element(again.getByText("原来选的 GLM 5.4 现在用不了，已改回自动"))
    .not.toBeInTheDocument();
});

const popup = () => document.querySelector("[data-slot=tooltip-popup]");

it("shows a cut-off group name in full on hover, and only then", async () => {
  reset();
  const long =
    "Vergil Huang (黄轩), Laughing YU (余磊), Bonnie Bao (鲍笛), Yifang LV (吕一方), Someone Else";
  readGroups.mockReturnValue(
    AsyncResult.success({
      ...reading,
      groups: [
        { chatId: "c1", name: long, messageCount: 35, kind: "read", reason: null },
        { chatId: "c2", name: "短群", messageCount: 1, kind: "read", reason: null },
      ],
    }),
  );
  await using screen = await render(panel(), { locale: "zh" });
  await expect.element(screen.getByText(long)).toBeVisible();
  // Browser tests load no stylesheet, so lay the name out as the 340px panel would cut it.
  const cut = screen.getByText(long).element() as HTMLElement;
  Object.assign(cut.style, {
    display: "block",
    width: "200px",
    overflow: "hidden",
    whiteSpace: "nowrap",
  });
  await screen.getByText(long).hover();
  await expect.poll(() => popup()?.textContent, { timeout: 3000 }).toBe(long);
  // A name that fits gets no tooltip: give it longer than the open delay to show up.
  await screen.getByText("短群").hover();
  await expect(
    expect.poll(() => popup()?.textContent, { timeout: 1500 }).toBe("短群"),
  ).rejects.toThrow();
});
