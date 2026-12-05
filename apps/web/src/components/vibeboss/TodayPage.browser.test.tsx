import { VibeBossError, type VibeBossTodayState } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { TodayPage } from "./TodayPage";

vi.mock("../../state/environments", () => ({ usePrimaryEnvironmentId: () => "local" }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("../../state/vibeboss", () => ({
  vibeBossEnvironment: {
    today: () => today,
    todayInsights: () => null,
    todayMeetings: () => meetings,
  },
}));
const meetings = Atom.make(AsyncResult.success({ status: "ok", connected: true, meetings: [] }));

const detail = "待办存档格式不完整，已保留原文件 /tmp/today-page-test/today.json";
const loaded: VibeBossTodayState = {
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
const today = Atom.make(() => read());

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
