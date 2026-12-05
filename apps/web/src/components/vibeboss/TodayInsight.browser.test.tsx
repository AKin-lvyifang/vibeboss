import { EnvironmentId, type VibeBossTodayInsights } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { fakeTimers, render } from "../../../test/render";
import { TodayInsight } from "./TodayInsight";

const { generate } = vi.hoisted(() => ({ generate: vi.fn() }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => generate }));
vi.mock("../../state/vibeboss", () => ({
  vibeBossEnvironment: {
    todayInsights: vi.fn(),
    generateTodayInsight: vi.fn(),
    updateToday: vi.fn(),
  },
}));
vi.mock("../../state/query", () => ({ useEnvironmentQuery: () => ({ data, refresh: vi.fn() }) }));

const date = "2026-01-02";
const data: VibeBossTodayInsights = {
  days: [],
  pendingDays: [date],
  report: null,
  running: null,
  lastError: null,
  schedule: { enabled: true, days: "daily", time: "09:00" },
};

it("opens yesterday's unfinished first report and resumes its own date", async () => {
  using _timers = fakeTimers({ now: new Date("2026-01-03T12:00:00") });
  const environmentId = EnvironmentId.make("local");
  generate.mockResolvedValue(AsyncResult.success(data));
  await using screen = await render(
    <TodayInsight
      environmentId={environmentId}
      state={{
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
      }}
      refreshState={vi.fn()}
      detailHidden={false}
      onDetailOpen={vi.fn()}
      onOpenGroups={vi.fn()}
      onLogin={vi.fn()}
      onOpenMeetings={vi.fn()}
      onSeen={vi.fn()}
    />,
    { locale: "zh" },
  );
  await screen.getByText(date.slice(5), { exact: true }).click();
  // The shared model and group entries stay on a past day too.
  await expect.element(screen.getByRole("button", { name: "每天 09:00 · 自动" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "读哪些群" })).toBeVisible();
  await screen.getByRole("button", { name: "现在生成" }).click();
  expect(generate).toHaveBeenCalledWith({ environmentId, input: { date } });
});
