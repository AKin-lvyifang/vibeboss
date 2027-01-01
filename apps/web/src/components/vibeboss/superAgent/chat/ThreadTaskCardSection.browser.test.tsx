import type { TaskCardEntry } from "@t3tools/client-runtime/vibeboss-task-cards";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { TaskCard, TaskCardStep } from "@t3tools/contracts/vibebossTaskCards";
import { expect, it, vi } from "vite-plus/test";
import { createStore } from "zustand";

import { render } from "../../../../../test/render";
import {
  type ChatTaskCardStore,
  ChatTaskCardStoreProvider,
  type LiveChatTaskCards,
} from "./chatTaskCards";
import { ThreadTaskCardSection } from "./ThreadTaskCardSection";

const home = EnvironmentId.make("home");
const step = (id: string, state: TaskCardStep["state"] = "todo"): TaskCardStep => ({
  id,
  title: `Step ${id}`,
  state,
  ask: false,
});
const steps = [step("one", "done"), step("two", "done"), step("three", "doing"), step("four")];
const card = {
  id: "card",
  title: "Island keeps its shape",
  size: "medium",
  status: "running",
  ask: null,
  waiting: null,
  pullRequest: null,
  stepsDone: 2,
  stepsTotal: 4,
  steps,
} as unknown as TaskCard;
const entry = { key: "home:card", environmentId: home, card } as unknown as TaskCardEntry;

function storeWith(task: { readonly detail?: TaskCard; readonly member?: boolean } | null) {
  const openDetails = vi.fn();
  const live = {
    host: { openDetails, machine: () => ({ online: true }) },
    chat: {
      task: task && { entry, detail: task.detail ?? card, role: null, member: !!task.member },
    },
  } as unknown as LiveChatTaskCards;
  const store: ChatTaskCardStore = createStore(() => live);
  return { store, openDetails };
}

const draw = (store: ChatTaskCardStore) => (
  <ChatTaskCardStoreProvider value={store}>
    <ThreadTaskCardSection compact={false} />
  </ChatTaskCardStoreProvider>
);

it("shows the three steps around the current one, all of them on request, and opens the task", async () => {
  const { store, openDetails } = storeWith({});
  await using screen = await render(draw(store));
  await expect.element(screen.getByText("Step three")).toBeVisible();
  expect(screen.getByText("Step one").query()).toBeNull();

  await screen.getByRole("button", { name: "All steps, 2 of 4 done" }).click();
  await expect.element(screen.getByText("Step one")).toBeVisible();
  expect(openDetails).not.toHaveBeenCalled();

  await screen.getByText("Island keeps its shape").click();
  expect(openDetails).toHaveBeenCalledWith(entry);
});

it("has nothing to unfold for a task without steps", async () => {
  const { store } = storeWith({ detail: { ...card, steps: [] } });
  await using screen = await render(draw(store));
  await expect.element(screen.getByText("Island keeps its shape")).toBeVisible();
  expect(screen.getByRole("button").elements()).toHaveLength(1);
});

it.each([null, { member: true }])(
  "stays away from a thread that leads no task: %o",
  async (task) => {
    const { store } = storeWith(task);
    await using screen = await render(draw(store));
    expect(screen.getByText("Task card").query()).toBeNull();
  },
);
