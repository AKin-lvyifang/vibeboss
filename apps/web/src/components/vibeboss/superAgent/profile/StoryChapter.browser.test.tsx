import "~/index.css";

import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  BearerConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import {
  DEFAULT_SUPER_AGENT_AUTO_START,
  NEW_SUPER_AGENT_SETUP,
  type SuperAgentProfile,
  type SuperAgentState,
  superAgentLevel,
  superAgentThreadId,
} from "@t3tools/contracts/vibebossSuperAgent";
import {
  type TaskCard,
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

import { environmentCatalog } from "~/connection/catalog";
import { appAtomRegistry } from "~/rpc/atomRegistry";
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

const LAPTOP = EnvironmentId.make("environment-laptop");
const OPENED = "2026-12-24T01:00:00.000Z";
const STATE: SuperAgentState = {
  revision: 1,
  host: { environmentId: ENVIRONMENT_ID, label: "Office", epoch: 1, claimedAt: OPENED },
  setup: { ...NEW_SUPER_AGENT_SETUP, phase: "done", entered: true },
  projectId: PROJECT_ID,
  threadId: superAgentThreadId,
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  drivers: [],
  robot: "crown",
  robotChosen: true,
  autoStart: DEFAULT_SUPER_AGENT_AUTO_START,
  level: superAgentLevel([]),
  firstOpenedAt: OPENED,
};
const PROFILE: SuperAgentProfile = {
  revision: "1",
  level: STATE.level,
  finishedCards: 2,
  knownDays: 9,
  words: [],
  chapters: { manner: [], about: [], story: [] },
};

const finishedCard = (id: string, title: string, finishedAt: string): TaskCard => ({
  id: TaskCardId.make(id),
  number: 1,
  revision: 1,
  projectId: PROJECT_ID,
  projectTitle: "EchoInk",
  title,
  kind: "feature",
  size: "small",
  status: "done",
  statusLine: `${title} result`,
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
  leadThreadId: null,
  followed: true,
  origin: "superAgent",
  idea: null,
  unread: false,
  settledAt: finishedAt,
  startedAt: finishedAt,
  finishedAt,
  createdAt: finishedAt,
  updatedAt: finishedAt,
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
});

const monthOf = ({ finishedAt }: TaskCard) => finishedAt!.slice(0, 7);

/** One per computer for the whole file, as the app keeps its subscription from test to test. */
const feeds = new Map<EnvironmentId, Queue.Queue<TaskCardEvent>>();
// Finished cards that were put away are in no live list.
const NONE_LIVE: TaskCardEvent = { kind: "snapshot", cards: [], threads: [], settledBefore: null };

/** The third chapter in the whole app, with what each of two computers finished. */
async function openStory(cards: Record<string, TaskCard[]>) {
  await using stack = new AsyncDisposableStack();
  for (const feed of feeds.values()) Queue.offerUnsafe(feed, NONE_LIVE);
  stack.use(installFakeEnvironment([threadWithHistory(superAgentThreadId, 0)]));
  const asked: { environmentId: EnvironmentId; month?: string | undefined }[] = [];
  const answer = (...args: Parameters<typeof answerRpc>) => stack.use(answerRpc(...args));
  answer(WS_METHODS.vibebossSuperAgentSubscribe, () =>
    Stream.concat(Stream.succeed(STATE), Stream.never),
  );
  answer(WS_METHODS.vibebossSuperAgentOpen, () => Effect.succeed(STATE));
  answer(WS_METHODS.vibebossSuperAgentProfile, () => Effect.succeed(PROFILE));
  answer(WS_METHODS.vibebossTaskCardsSubscribe, (_input, environmentId) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const feed = yield* Queue.unbounded<TaskCardEvent>();
        feeds.set(environmentId, feed);
        yield* Queue.offer(feed, NONE_LIVE);
        return Stream.fromQueue(feed);
      }),
    ),
  );
  answer(
    WS_METHODS.vibebossTaskCardsFinished,
    ({ month }: { readonly month?: string }, environmentId) =>
      Effect.sync(() => {
        asked.push({ environmentId, month });
        const own = cards[environmentId] ?? [];
        const months = [...Map.groupBy(own, monthOf)]
          .map(([name, those]) => ({ month: name, count: those.length }))
          .sort((a, b) => b.month.localeCompare(a.month));
        const shown = month ?? months[0]?.month ?? null;
        return { month: shown, months, cards: own.filter((card) => monthOf(card) === shown) };
      }),
  );
  answer(WS_METHODS.vibebossTaskCardsGet, ({ id }: { readonly id: string }, environmentId) =>
    Effect.succeed(cards[environmentId]!.find((card) => card.id === id)!),
  );
  answer(
    WS_METHODS.vibebossSuperAgentEarlierThreads,
    ({ projectId }: { readonly projectId?: string }, environmentId) =>
      Effect.succeed({
        projects:
          projectId === undefined
            ? [
                {
                  projectId: ProjectId.make(`deleted-${environmentId}`),
                  title: `On ${environmentId}`,
                  count: 1,
                },
              ]
            : [],
        threads:
          projectId === undefined
            ? []
            : [
                {
                  threadId: ThreadId.make("same-thread-id"),
                  title: `Thread on ${environmentId}`,
                  createdAt: "2026-12-20T01:00:00.000Z",
                },
              ],
        nextCursor: null,
      }),
  );
  await page.viewport(1280, 860);
  stack.defer(async () => {
    await runAtomCommand(appAtomRegistry, environmentCatalog.remove, LAPTOP);
  });
  const { router } = stack.use(await openApp("/super-agent?page=profile"));
  const connectionId = "bearer:laptop";
  await runAtomCommand(
    appAtomRegistry,
    environmentCatalog.register,
    new BearerConnectionRegistration({
      target: new BearerConnectionTarget({ environmentId: LAPTOP, label: "Laptop", connectionId }),
      profile: new BearerConnectionProfile({
        connectionId,
        environmentId: LAPTOP,
        label: "Laptop",
        httpBaseUrl: "http://laptop.test",
        wsBaseUrl: "ws://laptop.test",
      }),
      credential: new BearerConnectionCredential({ token: "token" }),
    }),
  );
  await page.getByRole("tab").nth(2).click();
  const story = page.getByRole("tabpanel");
  return {
    app: stack.move(),
    asked,
    router,
    story,
    row: (title: string) => story.getByRole("button", { name: title, exact: false }),
    month: story.getByRole("button", { name: /^(\w+ \d{4}|Earlier)$/ }),
    push: (environmentId: EnvironmentId, card: TaskCardSummary) =>
      Queue.offerUnsafe(feeds.get(environmentId)!, { kind: "changed", cards: [card] }),
  };
}

it("shows the latest month of all computers, and only asks those that have it", async () => {
  const { app, asked, month, row } = await openStory({
    [ENVIRONMENT_ID]: [finishedCard("old", "Office task", "2026-11-15T04:00:00.000Z")],
    [LAPTOP]: [
      finishedCard("new", "Laptop task", "2026-12-15T04:00:00.000Z"),
      finishedCard("older", "Laptop before", "2026-11-14T04:00:00.000Z"),
    ],
  });
  await using _app = app;
  await expect.element(row("Laptop task")).toBeVisible();
  await expect.element(month).toHaveTextContent("December 2026");
  await expect.element(row("Office task")).not.toBeInTheDocument();
  expect(asked.filter((one) => one.month !== undefined)).toEqual([]);

  await month.click();
  await page.getByRole("menuitemradio", { name: /November/ }).click();
  await expect.element(row("Office task")).toBeVisible();
  await expect.element(row("Laptop before")).toBeVisible();
  await expect.element(row("Laptop task")).not.toBeInTheDocument();
  // The office computer's own latest month is November, so that answer is used again.
  const picked = asked.filter((one) => one.month !== undefined);
  expect(new Set(picked.map((one) => `${one.environmentId} ${one.month}`))).toEqual(
    new Set([`${LAPTOP} 2026-11`]),
  );
});

it("keeps cards with the same id on two computers apart, and opens the details of each", async () => {
  const { app, story, row } = await openStory({
    [ENVIRONMENT_ID]: [finishedCard("same", "Office task", "2026-12-15T04:00:00.000Z")],
    [LAPTOP]: [finishedCard("same", "Laptop task", "2026-12-15T05:00:00.000Z")],
  });
  await using _app = app;
  await row("Laptop task").click();
  await expect.element(story.getByText("Laptop task result")).toBeVisible();
  await expect.element(story.getByText("Office task result")).not.toBeInTheDocument();
  await story.getByRole("button", { name: "Task details" }).click();
  const details = page.getByRole("dialog");
  await expect.element(details.getByRole("heading", { name: "Laptop task" })).toBeVisible();
});

it("reads the month again when a card is finished, written on afterwards or taken up again", async () => {
  const first = finishedCard("first", "First task", "2026-12-15T04:00:00.000Z");
  const putAway = finishedCard("put-away", "Put away", "2026-12-14T04:00:00.000Z");
  const cards = { [ENVIRONMENT_ID]: [first, putAway], [LAPTOP]: [] as TaskCard[] };
  const { app, story, month, row, push } = await openStory(cards);
  await using _app = app;
  await expect.element(row("First task")).toBeVisible();

  const second = finishedCard("second", "Second task", "2026-12-16T04:00:00.000Z");
  cards[LAPTOP] = [second];
  push(LAPTOP, second);
  await expect.element(row("Second task")).toBeVisible();

  const renamed = { ...first, revision: 2, title: "First task, renamed" };
  cards[ENVIRONMENT_ID] = [renamed, putAway];
  push(ENVIRONMENT_ID, renamed);
  await expect.element(row("First task, renamed")).toBeVisible();
  await expect.element(row("Put away")).toBeVisible();

  // The live list never had this one, so it never said the card was finished.
  cards[ENVIRONMENT_ID] = [renamed];
  push(ENVIRONMENT_ID, { ...putAway, revision: 2, status: "running", finishedAt: null });
  await expect.element(story.getByRole("heading", { name: "Under way" })).toBeVisible();
  await expect.element(row("Put away")).toBeVisible();
  await month.click();
  await page.getByRole("menuitemradio", { name: /December/ }).click();
  await expect.element(row("Second task")).toBeVisible();
  await expect.element(row("Put away")).not.toBeInTheDocument();
});

it("opens an earlier thread on the computer it is on", async () => {
  const { app, story, month, router } = await openStory({});
  await using _app = app;
  await expect.element(story.getByText("Finished tasks go here by themselves.")).toBeVisible();
  await month.click();
  await page.getByRole("menuitemradio", { name: /Earlier/ }).click();
  await story.getByRole("button", { name: `On ${LAPTOP}`, exact: false }).click();
  await story.getByRole("button", { name: `Thread on ${LAPTOP}`, exact: false }).click();
  await expect.poll(() => router.state.location.pathname).toBe(`/${LAPTOP}/same-thread-id`);
});
