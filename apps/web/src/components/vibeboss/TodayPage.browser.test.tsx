import {
  EnvironmentId,
  VibeBossError,
  type VibeBossTodayLogin,
  type VibeBossTodayState,
} from "@t3tools/contracts";
import { RegistryContext } from "@effect/atom-react";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";
import { useContext, useEffect, useState } from "react";
import { expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render } from "../../../test/render";
import { TodayLoginDialog } from "./TodayLoginDialog";
import { TodayPage } from "./TodayPage";

const loginCommands = vi.hoisted(() => ({ start: vi.fn(), read: vi.fn() }));

vi.mock("../../state/environments", () => ({ usePrimaryEnvironmentId: () => "local" }));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: unknown) => {
    if (command === "startTodayLogin") return loginCommands.start;
    if (command === "todayLogin") return loginCommands.read;
    return vi.fn(async () =>
      command === "setTodayDone"
        ? { _tag: "Success", value: { storeVersion: 2 } }
        : { _tag: "Success" },
    );
  },
}));
vi.mock("../../state/vibeboss", () => ({
  vibeBossEnvironment: {
    setTodayDone: "setTodayDone",
    startTodayLogin: "startTodayLogin",
    todayLogin: "todayLogin",
    today: () => today,
    todayInsights: () => null,
    todayMeetings: () => meetings,
    todayArchive: () => archive,
    todayModels: () => models,
    todayGroupReading: () => groupReading,
    todayAttention: () => attention,
    todayStateSnapshot: () => snapshot,
  },
}));
const meetings = Atom.make(AsyncResult.success({ status: "ok", connected: true, meetings: [] }));
const archive = Atom.make(AsyncResult.success({ todos: [] }));
const readAttention = vi.fn<
  () => AsyncResult.AsyncResult<
    { nextSnoozeAt: string | null; attentionTodos: Array<unknown> },
    never
  >
>(() => AsyncResult.success({ nextSnoozeAt: null, attentionTodos: [] }));
let attention = Atom.make(() => readAttention());
const readSnapshot = vi.fn<() => AsyncResult.AsyncResult<VibeBossTodayState, VibeBossError>>();
let snapshot = Atom.make(() => readSnapshot());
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

it("shows only when the last extraction ran, leaving its counts to the summary line", async () => {
  today = Atom.make(() => read());
  const lastRun = {
    at: "2026-12-05T08:31:00",
    added: 6,
    updated: 2,
    autoDone: 1,
    messages: 1315,
    gaps: [],
    error: null,
  };
  read.mockReturnValue(AsyncResult.success({ ...loaded, lastRun }));
  await using screen = await render(<TodayPage initialTab="todos" />, { locale: "zh" });
  await expect.element(screen.getByText("12-05 08:31", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("读了 1315 条：自动完成 1 件，新增 6 件")).toBeVisible();
  await expect.element(screen.getByText(/新增 6 · /)).not.toBeInTheDocument();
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

const lark = (id: string, patch: object) => ({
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
const reminder = (todoId: string) => ({
  todoId,
  title: todoId,
  project: "商服产品",
  reasons: [{ kind: "overdue" as const, days: 1 }],
  snooze: "later" as const,
});
let registry: AtomRegistry.AtomRegistry | null = null;
/** The registry the page reads, so a test can play another window's change. */
function Grab() {
  const current = useContext(RegistryContext);
  useEffect(() => {
    registry = current;
  }, [current]);
  return null;
}

it("reloads the groups when another window changes the do-now list on an older server", async () => {
  today = Atom.make(() => read());
  attention = Atom.make(() => readAttention());
  read.mockReturnValue(
    AsyncResult.success({
      ...loaded,
      todos: [lark("回复施雨纯", {}), lark("写发版说明", { tier: "mid" })],
    }),
  );
  readAttention.mockReturnValue(
    AsyncResult.success({ nextSnoozeAt: null, attentionTodos: [reminder("回复施雨纯")] }),
  );
  await using screen = await render(
    <>
      <TodayPage initialTab="todos" />
      <Grab />
    </>,
    { locale: "zh" },
  );
  await expect.element(screen.getByRole("heading", { name: "现在该做" })).toBeVisible();

  // Window A completed it; this window only hears of it through the lightweight list.
  read.mockReturnValue(
    AsyncResult.success({
      ...loaded,
      todos: [
        lark("回复施雨纯", { done: true, doneAt: "2026-12-06T10:00:00" }),
        lark("写发版说明", { tier: "mid" }),
      ],
    }),
  );
  readAttention.mockReturnValue(AsyncResult.success({ nextSnoozeAt: null, attentionTodos: [] }));
  registry?.refresh(attention);
  await expect.element(screen.getByRole("heading", { name: "现在该做" })).not.toBeInTheDocument();
  await expect.element(screen.getByText("写发版说明")).toBeVisible();
  await expect.element(screen.getByText("回复施雨纯", { exact: true })).not.toBeInTheDocument();
});

it("drops the snooze mark once the snooze comes due and the to-do is back on top", async () => {
  // The page reads its clock from Date.now; stepping it plays the two hours passing.
  const clock = vi.spyOn(Date, "now").mockReturnValue(new Date("2026-12-07T10:00:00").getTime());
  try {
    today = Atom.make(() => read());
    attention = Atom.make(() => readAttention());
    read.mockReturnValue(
      AsyncResult.success({
        ...loaded,
        todos: [
          lark("整理粒度方案", {
            snoozedUntil: "2026-12-07T12:00:00",
            snoozeMode: "later",
          }),
        ],
      }),
    );
    readAttention.mockReturnValue(
      AsyncResult.success({ nextSnoozeAt: "2026-12-07T12:00:00", attentionTodos: [] }),
    );
    await using screen = await render(
      <>
        <TodayPage initialTab="todos" focusTodoId="整理粒度方案" />
        <Grab />
      </>,
      { locale: "zh" },
    );
    const panel = screen.getByRole("complementary");
    await expect.element(panel.getByText("12:00 后再提")).toBeVisible();
    await expect.element(panel.getByText("为什么现在提醒")).not.toBeInTheDocument();

    clock.mockReturnValue(new Date("2026-12-07T12:01:00").getTime());
    readAttention.mockReturnValue(
      AsyncResult.success({ nextSnoozeAt: null, attentionTodos: [reminder("整理粒度方案")] }),
    );
    registry?.refresh(attention);
    await expect.element(panel.getByText("为什么现在提醒")).toBeVisible();
    await expect.element(panel.getByText("12:00 后再提")).not.toBeInTheDocument();
  } finally {
    clock.mockRestore();
  }
});

/** Opens Today on a server with store versions, showing `todos` at version 1. */
async function openVersioned(todos: Array<ReturnType<typeof lark>>, patch: object = {}) {
  today = Atom.make(() => read());
  attention = Atom.make(() => readAttention());
  snapshot = Atom.make(() => readSnapshot());
  const shown = { ...loaded, storeVersion: 1, runtimeStatusKnown: true, todos, ...patch };
  read.mockReset();
  read.mockReturnValue(AsyncResult.success(shown));
  readSnapshot.mockReset();
  readSnapshot.mockReturnValue(AsyncResult.success(shown));
  readAttention.mockReturnValue(
    AsyncResult.success({ storeVersion: 1, nextSnoozeAt: null, attentionTodos: [] }),
  );
  return render(
    <>
      <TodayPage initialTab="todos" />
      <Grab />
    </>,
    { locale: "zh" },
  );
}

/** Another window saved: the list is unchanged except for its version, the snapshot is newer. */
function anotherWindowSaved(version: number, todos: Array<ReturnType<typeof lark>>) {
  readSnapshot.mockReturnValue(
    AsyncResult.success({ ...loaded, storeVersion: version, runtimeStatusKnown: false, todos }),
  );
  readAttention.mockReturnValue(
    AsyncResult.success({ storeVersion: version, nextSnoozeAt: null, attentionTodos: [] }),
  );
  registry?.refresh(attention);
}

it("follows another window completing an ordinary to-do, without the full read", async () => {
  await using screen = await openVersioned([
    lark("写发版说明", { tier: "mid" }),
    lark("约 Bonnie", { tier: "mid" }),
  ]);
  await expect.element(screen.getByText("写发版说明")).toBeVisible();
  const fullReads = read.mock.calls.length;

  anotherWindowSaved(2, [
    lark("写发版说明", { tier: "mid", done: true, doneAt: "2026-12-06T10:00:00" }),
    lark("约 Bonnie", { tier: "mid" }),
  ]);
  await expect.element(screen.getByText("写发版说明")).not.toBeInTheDocument();
  await expect.element(screen.getByText("约 Bonnie")).toBeVisible();
  expect(read.mock.calls.length).toBe(fullReads);
});

it("keeps its own change when an older snapshot arrives after it", async () => {
  await using screen = await openVersioned([lark("写发版说明", { tier: "mid" })]);
  await expect.element(screen.getByText("写发版说明")).toBeVisible();

  // The page completes it; the server answers with version 2.
  readSnapshot.mockReturnValue(
    AsyncResult.success({
      ...loaded,
      storeVersion: 2,
      runtimeStatusKnown: false,
      todos: [lark("写发版说明", { tier: "mid", done: true, doneAt: "2026-12-06T10:00:00" })],
    }),
  );
  await screen.getByRole("button", { name: "标为完成" }).click();
  await expect.element(screen.getByText("写发版说明")).not.toBeInTheDocument();

  // A snapshot taken before the change lands late.
  readSnapshot.mockReturnValue(
    AsyncResult.success({
      ...loaded,
      storeVersion: 1,
      runtimeStatusKnown: false,
      todos: [lark("写发版说明", { tier: "mid" })],
    }),
  );
  registry?.refresh(snapshot);
  await expect.poll(() => readSnapshot.mock.calls.length).toBeGreaterThan(2);
  await expect.element(screen.getByText("写发版说明")).not.toBeInTheDocument();
});

it("keeps showing a signed-in agent while a passive snapshot has not checked it", async () => {
  await using screen = await openVersioned([lark("写发版说明", { tier: "mid" })]);
  await expect.element(screen.getByRole("button", { name: "立即提取" })).toBeVisible();
  readSnapshot.mockReturnValue(
    AsyncResult.success({
      ...loaded,
      storeVersion: 2,
      runtimeStatusKnown: false,
      agent: { added: false, installed: false, signedIn: false },
      reminders: "unavailable",
      todos: [lark("写发版说明", { tier: "mid" }), lark("约 Bonnie", { tier: "mid" })],
    }),
  );
  readAttention.mockReturnValue(
    AsyncResult.success({ storeVersion: 2, nextSnoozeAt: null, attentionTodos: [] }),
  );
  registry?.refresh(attention);
  await expect.element(screen.getByText("约 Bonnie")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "立即提取" })).toBeVisible();
  await expect.element(screen.getByText("Doubao Work 已退出登录")).not.toBeInTheDocument();
});

it("shows extraction starting and moving between batches at the same store version", async () => {
  await using screen = await openVersioned([lark("写发版说明", { tier: "mid" })]);
  await expect.element(screen.getByRole("button", { name: "立即提取" })).toBeVisible();

  // Extraction progress does not move the store version; the later snapshot must still win.
  const extracting = (running: VibeBossTodayState["running"]) =>
    AsyncResult.success({
      ...loaded,
      storeVersion: 1,
      runtimeStatusKnown: false,
      running,
      todos: [lark("写发版说明", { tier: "mid" })],
    });
  readSnapshot.mockReturnValue(extracting({ phase: "fetching", startedAt: "2026-12-06T10:00:00" }));
  await screen.getByRole("button", { name: "立即提取" }).click();
  await expect.element(screen.getByText("正在读取飞书消息")).toBeVisible();

  readSnapshot.mockReturnValue(
    extracting({ phase: "judging", step: 1, startedAt: "2026-12-06T10:00:00" }),
  );
  await expect.element(screen.getByText("正在整理第 1 批")).toBeVisible();
});

it("catches up on the next list read after a snapshot fails", async () => {
  await using screen = await openVersioned([lark("写发版说明", { tier: "mid" })]);
  await expect.element(screen.getByText("写发版说明")).toBeVisible();
  const snapshotsBefore = readSnapshot.mock.calls.length;

  readSnapshot.mockReturnValue(AsyncResult.fail(new VibeBossError({ detail: "offline" })));
  // Each list read is a new answer with its own time, as from the server.
  readAttention.mockImplementation(() =>
    AsyncResult.success({ storeVersion: 2, nextSnoozeAt: null, attentionTodos: [] }),
  );
  registry?.refresh(attention);
  await expect.poll(() => readSnapshot.mock.calls.length).toBe(snapshotsBefore + 1);

  // The list answers v2 again; the page is still on v1, so it tries the snapshot once more.
  readSnapshot.mockReturnValue(
    AsyncResult.success({
      ...loaded,
      storeVersion: 2,
      runtimeStatusKnown: false,
      todos: [lark("写发版说明", { tier: "mid", done: true, doneAt: "2026-12-06T10:00:00" })],
    }),
  );
  registry?.refresh(attention);
  await expect.element(screen.getByText("写发版说明")).not.toBeInTheDocument();
});

it("only checks an active Doubao login and ignores completion after closing it", async () => {
  const onSignedIn = vi.fn();
  const missing: VibeBossTodayLogin = {
    phase: "missing",
    qr: null,
    message: null,
    signedIn: false,
  };
  const installing: VibeBossTodayLogin = { ...missing, phase: "installing" };
  const signedIn = { _tag: "Success", value: { ...missing, phase: "done", signedIn: true } };
  const firstRead = Promise.withResolvers<typeof signedIn>();
  loginCommands.start.mockReset().mockResolvedValue({ _tag: "Success", value: installing });
  loginCommands.read.mockReset().mockReturnValueOnce(firstRead.promise).mockResolvedValue(signedIn);

  function Login({ initial }: { readonly initial: VibeBossTodayLogin }) {
    const [open, setOpen] = useState(true);
    return open ? (
      <TodayLoginDialog
        environmentId={EnvironmentId.make("local")}
        initial={initial}
        onSignedIn={onSignedIn}
        onClose={() => setOpen(false)}
      />
    ) : null;
  }

  await using screen = await render(<Login initial={missing} />, { locale: "en" });
  await expect.element(screen.getByRole("button", { name: "Download and install" })).toBeVisible();
  using _timers = fakeTimers();
  await act(() => vi.advanceTimersByTimeAsync(6_000));
  expect(loginCommands.read).not.toHaveBeenCalled();

  const install = screen.getByRole("button", { name: "Download and install" }).element();
  await act(() => (install as HTMLButtonElement).click());
  expect(loginCommands.start).toHaveBeenCalledWith(
    { environmentId: "local", input: { install: true } },
    { signal: expect.any(AbortSignal) },
  );
  await act(() => vi.advanceTimersByTimeAsync(6_000));
  expect(loginCommands.read).toHaveBeenCalledTimes(1);

  const close = screen.getByRole("button", { name: "Close" }).element();
  await act(() => (close as HTMLButtonElement).click());
  expect(loginCommands.read.mock.calls[0]?.[1].signal.aborted).toBe(true);
  await act(() => firstRead.resolve(signedIn));
  expect(onSignedIn).not.toHaveBeenCalled();

  await screen.rerender(<Login key="next-login" initial={{ ...missing, phase: "waiting" }} />);
  await act(() => vi.advanceTimersByTimeAsync(2_000));
  expect(onSignedIn).toHaveBeenCalledTimes(1);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});
