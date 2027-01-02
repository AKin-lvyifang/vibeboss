import "~/index.css";

import { taskCardKey } from "@t3tools/client-runtime/vibeboss-task-cards";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import {
  DEFAULT_SUPER_AGENT_AUTO_START,
  NEW_SUPER_AGENT_SETUP,
  type SuperAgentState,
  superAgentLevel,
  superAgentThreadId,
} from "@t3tools/contracts/vibebossSuperAgent";
import {
  type TaskCard,
  type TaskCardAsk,
  type TaskCardEvent,
  TaskCardId,
} from "@t3tools/contracts/vibebossTaskCards";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import * as Driver from "../../../../../../packages/client-runtime/src/connection/driver";
import {
  answerRpc,
  ENVIRONMENT_ID,
  fakeDriver,
  installFakeEnvironment,
  PROJECT_ID,
  threadWithHistory,
} from "../../../../test/fakeEnvironment";

// The app connects through this layer, so it has to be the sample one before the app is loaded.
const { build } = Layer.succeed(Driver.ConnectionDriver, fakeDriver as never) as unknown as {
  readonly build: unknown;
};
Object.assign(Driver.layer, { build });
const { openApp } = await import("../../../../test/openApp");
const { useTaskCardStore } = await import("./taskCardStore");

const AT = "2026-12-20T01:00:00.000Z";
const STATE: SuperAgentState = {
  revision: 1,
  host: { environmentId: ENVIRONMENT_ID, label: "Office", epoch: 1, claimedAt: AT },
  setup: { ...NEW_SUPER_AGENT_SETUP, phase: "done", entered: true },
  projectId: PROJECT_ID,
  threadId: superAgentThreadId,
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  drivers: [],
  robot: "crown",
  robotChosen: true,
  autoStart: DEFAULT_SUPER_AGENT_AUTO_START,
  level: superAgentLevel([]),
};
const LEAD = threadWithHistory("lead", 1);
const MEMBER = { ...threadWithHistory("member", 1), providerSubagentOf: LEAD.id };
const DONE: TaskCard = {
  id: TaskCardId.make("card"),
  number: 1,
  revision: 1,
  projectId: PROJECT_ID,
  projectTitle: "EchoInk",
  title: "Larger title",
  kind: "feature",
  size: "small",
  status: "done",
  statusLine: null,
  working: [],
  reworkCount: 0,
  ask: null,
  waiting: null,
  planVersion: 1,
  provisional: false,
  asksAt: [],
  stepsDone: 1,
  stepsTotal: 1,
  stepMarks: ["done"],
  pullRequest: null,
  pullRequestCount: 0,
  leadThreadId: LEAD.id,
  followed: true,
  origin: "superAgent",
  idea: null,
  unread: false,
  settledAt: null,
  startedAt: AT,
  finishedAt: AT,
  createdAt: AT,
  updatedAt: AT,
  description: "",
  steps: [],
  gates: [],
  changes: [],
  decisions: [],
  qa: null,
  report: null,
  picks: [],
  grants: [],
  roles: [],
  lead: null,
  pullRequests: [],
};
const TO_ACCEPT: TaskCard = {
  ...DONE,
  status: "check",
  finishedAt: null,
  ask: { id: "ask", gate: "check", question: null, options: [] } as unknown as TaskCardAsk,
};

/** One for the whole file, as the app keeps its subscription from test to test. */
let feed: Queue.Queue<TaskCardEvent> | undefined;
let card = DONE;
const snapshot = (): TaskCardEvent => ({
  kind: "snapshot",
  cards: [card],
  threads: [],
  settledBefore: null,
});

/** The whole app at `path`, with the task's details open. */
async function openDetails(path: string, next: TaskCard) {
  await using stack = new AsyncDisposableStack();
  stack.use(installFakeEnvironment([LEAD, MEMBER, threadWithHistory(superAgentThreadId, 0)]));
  const answer = (...args: Parameters<typeof answerRpc>) => stack.use(answerRpc(...args));
  answer(WS_METHODS.vibebossSuperAgentSubscribe, () =>
    Stream.concat(Stream.succeed(STATE), Stream.never),
  );
  answer(WS_METHODS.vibebossSuperAgentOpen, () => Effect.succeed(STATE));
  answer(WS_METHODS.vibebossTaskCardsGet, () => Effect.sync(() => card));
  answer(WS_METHODS.vibebossTaskCardsSubscribe, () =>
    Stream.unwrap(
      Effect.gen(function* () {
        feed = yield* Queue.unbounded<TaskCardEvent>();
        yield* Queue.offer(feed, snapshot());
        return Stream.fromQueue(feed);
      }),
    ),
  );
  card = next;
  if (feed) Queue.offerUnsafe(feed, snapshot());
  await page.viewport(1440, 900);
  const { router } = stack.use(await openApp(path));
  await expect.element(page.getByRole("main")).toBeVisible();
  const details = { key: taskCardKey(ENVIRONMENT_ID, card.id), report: false };
  useTaskCardStore.setState({ details, rework: null });
  stack.defer(() => useTaskCardStore.setState({ details: null, rework: null }));
  const dialog = page.getByRole("dialog", { name: card.title });
  await expect.element(dialog).toBeVisible();
  return {
    app: stack.move(),
    router,
    dialog,
    rework: dialog.getByRole("button", { name: "Rework", exact: true }),
    composer: page.getByTestId("composer-editor"),
  };
}

it("offers no second way to send finished work back beside the conversation that takes it", async () => {
  const { app, rework } = await openDetails(`/${ENVIRONMENT_ID}/lead`, DONE);
  await using _app = app;
  await expect.element(rework).not.toBeInTheDocument();
});

it("turns down work in its own conversation by writing there", async () => {
  const { app, dialog, rework, composer } = await openDetails(`/${ENVIRONMENT_ID}/lead`, TO_ACCEPT);
  await using _app = app;
  await rework.click();
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(composer).toHaveFocus();
  expect(useTaskCardStore.getState().rework).toBeNull();
});

it("opens the task's conversation from a member's", async () => {
  const { app, dialog, rework, router } = await openDetails(`/${ENVIRONMENT_ID}/member`, DONE);
  await using _app = app;
  await rework.click();
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.poll(() => router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/lead`);
});

it("keeps the user on the Super Agent's page, with an input in the list of tasks", async () => {
  const { app, dialog, rework, router } = await openDetails("/super-agent", DONE);
  await using _app = app;
  await rework.click();
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(page.getByRole("textbox", { name: "What is wrong" })).toHaveFocus();
  expect(router.state.location.pathname).toBe("/super-agent");
});
