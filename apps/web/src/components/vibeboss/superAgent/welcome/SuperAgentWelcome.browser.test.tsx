import "~/index.css";

import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import {
  DEFAULT_SUPER_AGENT_AUTO_START,
  NEW_SUPER_AGENT_SETUP,
  SuperAgentError,
  type SuperAgentSetup,
  type SuperAgentState,
  superAgentLevel,
  superAgentThreadId,
} from "@t3tools/contracts/vibebossSuperAgent";
import {
  type TaskCardEvent,
  TaskCardId,
  type TaskCardSummary,
} from "@t3tools/contracts/vibebossTaskCards";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import * as Driver from "../../../../../../../packages/client-runtime/src/connection/driver";
import {
  answerRpc,
  ENVIRONMENT_ID,
  fakeDriver,
  installFakeEnvironment,
  PROJECT_ID,
  threadWithHistory,
} from "../../../../../test/fakeEnvironment";

// The app connects through this layer, so it has to be the sample one before the app is loaded.
const { build } = Layer.succeed(Driver.ConnectionDriver, fakeDriver as never) as unknown as {
  readonly build: unknown;
};
Object.assign(Driver.layer, { build });
const { openApp } = await import("../../../../../test/openApp");

const MODEL = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
const stateWith = (setup: SuperAgentSetup): SuperAgentState => ({
  revision: 1,
  host: {
    environmentId: ENVIRONMENT_ID,
    label: "Office",
    epoch: 1,
    claimedAt: "2026-12-20T01:00:00.000Z",
  },
  setup,
  projectId: PROJECT_ID,
  threadId: superAgentThreadId,
  modelSelection: MODEL,
  drivers: [],
  robot: "crown",
  robotChosen: true,
  autoStart: DEFAULT_SUPER_AGENT_AUTO_START,
  level: superAgentLevel([]),
});

const READ: SuperAgentSetup = {
  phase: "running",
  entered: false,
  finished: [
    { step: "personal", count: 14 },
    { step: "rules", count: 9 },
    { step: "lessons", count: 23 },
    { step: "projects", count: 5 },
  ],
  notes: [
    {
      chapter: "manner",
      text: "## Asking\n- **Merging** waits for you\n- Reports start with the result",
    },
    { chapter: "story", text: "**Push fixed**: EchoInk sends again" },
  ],
};
const DONE: SuperAgentSetup = {
  ...READ,
  phase: "done",
  finished: [...READ.finished, { step: "saving" }],
};
const failedWith = (failure: NonNullable<SuperAgentSetup["failure"]>): SuperAgentSetup => ({
  ...READ,
  phase: "failed",
  failure,
});

const AT = "2026-12-20T01:00:00.000Z";
const CARD: TaskCardSummary = {
  id: TaskCardId.make("card-1"),
  number: 1,
  revision: 1,
  projectId: PROJECT_ID,
  projectTitle: "EchoInk",
  title: "Larger title",
  kind: "feature",
  size: "small",
  status: "running",
  statusLine: null,
  working: [],
  reworkCount: 0,
  ask: null,
  waiting: null,
  planVersion: 1,
  provisional: false,
  asksAt: [],
  stepsDone: 0,
  stepsTotal: 1,
  stepMarks: ["doing"],
  pullRequest: null,
  pullRequestCount: 0,
  leadThreadId: null,
  followed: true,
  origin: "superAgent",
  idea: null,
  unread: false,
  settledAt: null,
  startedAt: AT,
  finishedAt: null,
  createdAt: AT,
  updatedAt: AT,
};

/** One server for the whole file, as the app keeps its connection from test to test. */
const server = {
  setup: NEW_SUPER_AGENT_SETUP,
  asked: [] as string[],
  refuses: false,
  feed: undefined as Queue.Queue<SuperAgentState> | undefined,
  show(next: SuperAgentSetup) {
    server.setup = next;
    if (server.feed) Queue.offerUnsafe(server.feed, stateWith(next));
  },
};
void answerRpc(WS_METHODS.vibebossSuperAgentSubscribe, () =>
  Stream.unwrap(
    Effect.gen(function* () {
      server.feed = yield* Queue.unbounded<SuperAgentState>();
      yield* Queue.offer(server.feed, stateWith(server.setup));
      return Stream.fromQueue(server.feed);
    }),
  ),
);
void answerRpc(WS_METHODS.vibebossSuperAgentOpen, () => Effect.sync(() => stateWith(server.setup)));
void answerRpc(
  WS_METHODS.vibebossSuperAgentSetup,
  ({ action }: { readonly action: "start" | "enter" }) =>
    Effect.suspend(() => {
      server.asked.push(action);
      if (server.refuses) return Effect.fail(new SuperAgentError({ code: "failed", detail: "" }));
      const { failure, ...rest } = server.setup;
      server.show(
        action === "start"
          ? { ...rest, phase: "running", entered: false }
          : { ...rest, entered: true, ...(failure && { failure }) },
      );
      return Effect.succeed(stateWith(server.setup));
    }),
);

/** The whole app on the Super Agent's page, for a user whose first visit got this far. */
async function openWelcome(first: SuperAgentSetup) {
  await using stack = new AsyncDisposableStack();
  stack.use(installFakeEnvironment([threadWithHistory(superAgentThreadId, 0)]));
  server.asked = [];
  server.refuses = false;
  server.show(first);
  await page.viewport(1440, 900);
  const screen = stack.use(await openApp("/super-agent"));
  return {
    app: stack.move(),
    router: screen.router,
    button: (name: string) => page.getByRole("button", { name, exact: true }),
    guide: page.getByRole("region", { name: "First visit to the Super Agent" }),
    composer: page.getByTestId("composer-editor"),
  };
}

it("dots the rail for a reply nobody opened, until a task needs the user", async () => {
  const thread = threadWithHistory(superAgentThreadId, 1);
  await using stack = new AsyncDisposableStack();
  stack.use(installFakeEnvironment([{ ...thread, unread: true }]));
  let feed: Queue.Queue<TaskCardEvent>;
  const snapshot = (status: TaskCardSummary["status"]): TaskCardEvent => ({
    kind: "snapshot",
    cards: [{ ...CARD, status }],
    threads: [],
    settledBefore: null,
  });
  const show = (status: TaskCardSummary["status"]) => Queue.offerUnsafe(feed, snapshot(status));
  const subscribeCards = Effect.gen(function* () {
    feed = yield* Queue.unbounded<TaskCardEvent>();
    yield* Queue.offer(feed, snapshot("running"));
    return Stream.fromQueue(feed);
  });
  stack.use(answerRpc(WS_METHODS.vibebossTaskCardsSubscribe, () => Stream.unwrap(subscribeCards)));
  server.show(DONE);
  await page.viewport(1440, 900);
  stack.use(await openApp("/today"));
  const entry = page.getByRole("button", { name: "Super Agent", exact: true });
  const dot = () => entry.element().querySelector("[data-slot=unread-dot]");
  await expect.poll(dot).not.toBeNull();

  show("confirm");
  await expect.element(entry).toHaveTextContent("1");
  expect(dot()).toBeNull();

  show("running");
  await expect.poll(dot).not.toBeNull();
  stack.use(installFakeEnvironment([thread]));
  await expect.poll(dot).toBeNull();
});

const clickTwice = (element: Element) => {
  (element as HTMLElement).click();
  (element as HTMLElement).click();
};

it("introduces the Super Agent, and Next starts the first memory once", async () => {
  const { app, guide, button } = await openWelcome(NEW_SUPER_AGENT_SETUP);
  await using _app = app;
  await expect.element(guide.getByText("Just tell the Super Agent")).toBeVisible();

  await expect.element(button("Next")).toBeVisible();
  clickTwice(button("Next").element());
  await expect.element(guide.getByText("Preparing its first memory")).toBeVisible();
  expect(server.asked).toEqual(["start"]);
});

it("walks its sample card up to the merge, which the user decides without any request", async () => {
  const { app, button } = await openWelcome(NEW_SUPER_AGENT_SETUP);
  await using _app = app;
  await expect.element(button("Not now"), { timeout: 8_000 }).toBeVisible();
  await button("Not now").click();
  await expect.element(button("Not now")).not.toBeInTheDocument();
  await button("Merge").click();
  await expect.element(button("Play again")).toBeVisible();
  expect(server.asked).toEqual([]);
});

it("shows what was read, also after a visit to another page", async () => {
  const { app, router, guide } = await openWelcome(READ);
  await using _app = app;
  await expect.element(guide.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "94");
  for (const text of ["14 items", "9 items", "23 items", "5 projects"]) {
    await expect.element(guide.getByText(text, { exact: true })).toBeVisible();
  }
  for (const name of ["Asking", "Our story"])
    await expect.element(guide.getByRole("heading", { name })).toBeVisible();
  for (const text of ["Merging waits for you", "Push fixed: EchoInk sends again"])
    await expect.element(guide.getByRole("listitem").filter({ hasText: text })).toBeVisible();

  await router.navigate({ to: "/super-agent", search: { page: "profile" } });
  await expect.element(guide).not.toBeInTheDocument();
  server.show(DONE);
  await router.navigate({ to: "/super-agent" });
  await expect.element(guide.getByText("The first memory is ready")).toBeVisible();
});

it("lies over the tasks on a narrow window too, and gives them back at the end", async () => {
  const { app, guide, button } = await openWelcome(DONE);
  await using _app = app;
  const tasks = page.getByRole("dialog", { name: "Workspace panel" });
  await expect.element(guide).toBeVisible();
  await page.viewport(390, 844);
  await expect.element(tasks).not.toBeInTheDocument();
  await button("Get started").click();
  await expect.element(guide).not.toBeInTheDocument();
  await expect.element(tasks).toBeVisible();
});

it.each([
  [1440, 900],
  [1000, 560],
  [390, 700],
])("keeps the button on screen under a long document at %i by %i", async (width, height) => {
  const { app, guide, button } = await openWelcome({
    ...DONE,
    notes: [
      { chapter: "manner", text: `## Asking\n${"- One more rule to keep in mind\n".repeat(60)}` },
    ],
  });
  await using _app = app;
  await page.viewport(width, height);
  await expect.element(button("Get started")).toBeInViewport({ ratio: 1 });
  const document = guide.getByRole("region", { name: "Agent profile" }).element();
  expect(document.scrollHeight).toBeGreaterThan(document.clientHeight);
});

it("goes in once, and leaves the cursor in the composer", async () => {
  const { app, guide, button, composer } = await openWelcome(DONE);
  await using _app = app;
  await expect.element(button("Get started")).toBeVisible();
  clickTwice(button("Get started").element());
  await expect.element(guide).not.toBeInTheDocument();
  await expect.element(composer).toHaveFocus();
  expect(server.asked).toEqual(["enter"]);
});

it("offers to go on after the user went in without the whole memory", async () => {
  const { app, guide, button, composer } = await openWelcome(failedWith({ reason: "failed" }));
  await using _app = app;
  await button("Go in, finish later").click();
  await expect.element(guide).not.toBeInTheDocument();
  await expect.element(composer).toHaveFocus();
  await expect.element(page.getByText("The first memory is not finished")).toBeVisible();

  await button("Continue").click();
  await expect.element(guide.getByText("Preparing its first memory")).toBeVisible();
  expect(server.asked).toEqual(["enter", "start"]);
});

it.each([
  [{ reason: "quota", provider: "Claude" }, "The Claude quota is used up"],
  [{ reason: "quota" }, "The quota is used up"],
  [{ reason: "unavailable" }, "No agent is available"],
  [{ reason: "interrupted" }, "VibeBoss restarted in the middle of it"],
  [{ reason: "failed" }, "It did not work this time"],
] as const)("says why it stopped: %o", async (failure, text) => {
  const { app, guide, button } = await openWelcome(failedWith(failure));
  await using _app = app;
  await expect.element(guide.getByText(text, { exact: true })).toBeVisible();
  await button("Retry").click();
  await expect.element(guide.getByText(text, { exact: true })).not.toBeInTheDocument();
  expect(server.asked).toEqual(["start"]);
});

it("says when the quota is back", async () => {
  const resetsAt = "2099-05-06T07:08:00.000Z";
  const { app, guide } = await openWelcome(
    failedWith({ reason: "quota", provider: "Claude", resetsAt }),
  );
  await using _app = app;
  await expect
    .element(guide.getByText(/^The Claude quota is used up, back at .*2099/u))
    .toBeVisible();
});

it("has nothing to show for someone without memories", async () => {
  const { app, guide, button } = await openWelcome({
    phase: "done",
    entered: false,
    finished: [
      { step: "personal", count: 0 },
      { step: "rules", count: 0 },
      { step: "lessons", count: 0 },
      { step: "projects", count: 0 },
      { step: "saving" },
    ],
    notes: [],
  });
  await using _app = app;
  await expect.element(guide.getByText("Ready to start")).toBeVisible();
  await expect.element(guide.getByText("None", { exact: true })).toHaveLength(4);
  await expect
    .element(guide.getByRole("region", { name: "Agent profile" }))
    .not.toBeInTheDocument();
  await expect.element(button("Get started")).toBeEnabled();
});

it("says when a request failed, and lets the user try again", async () => {
  const { app, guide, button } = await openWelcome(NEW_SUPER_AGENT_SETUP);
  await using _app = app;
  server.refuses = true;
  await button("Next").click();
  await expect.element(page.getByText("The first memory did not start")).toBeVisible();
  await expect.element(button("Next")).toBeEnabled();

  server.refuses = false;
  await button("Next").click();
  await expect.element(guide.getByText("Preparing its first memory")).toBeVisible();
  expect(server.asked).toEqual(["start", "start"]);
});
