// Development only: the whole app on sample data, to compare its conversation with the approved design.
// /dev/super-agent-chat.html?state=on_flat&theme=dark
/// <reference types="vite-plus/client" />
import "./super-agent-chat.gt";
import "@fontsource-variable/inter";
import "../src/index.css";

import { type CommandId, EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationV2DispatchCommandError,
} from "@t3tools/contracts/orchestrationV2";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type { VibeBossKnowledgeSelection } from "@t3tools/contracts/vibebossKnowledge";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import {
  DEFAULT_SUPER_AGENT_AUTO_START,
  SuperAgentError,
  type SuperAgentState,
  superAgentLevel,
  superAgentProjectId,
  superAgentThreadId,
} from "@t3tools/contracts/vibebossSuperAgent";
import {
  DEFAULT_TASK_CARD_SETTINGS,
  type TaskCard,
  type TaskCardEvent,
} from "@t3tools/contracts/vibebossTaskCards";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  BearerConnectionTarget,
  ConnectionTransientError,
} from "@t3tools/client-runtime/connection";
import { createMemoryHistory } from "@tanstack/react-router";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { setLocale } from "gt-react";
import { createRoot } from "react-dom/client";

import * as Driver from "../../../packages/client-runtime/src/connection/driver";
import {
  answerRpc,
  dispatchedCommands,
  fakeDriver,
  installFakeEnvironment,
  pushThreadEvent,
} from "../test/fakeEnvironment";
import {
  CHAT_STATES,
  type ChatState,
  chatThread,
  helpers,
  HOME,
  justSent,
  MODEL,
  PROJECTS,
  sentRow,
  setupAfter,
  superAgentThread,
  versionIdOf,
  withApproval,
  WORK,
} from "./fixtures/superAgentChat";

const query = new URLSearchParams(location.search);
const name = query.get("state") ?? "";
const state: ChatState | undefined = CHAT_STATES[name];
const LABELS: Readonly<Record<string, readonly [string, string]>> = {
  [WORK]: ["公司电脑", "laptop"],
  [HOME]: ["主电脑", "desktop"],
};

/** Every request the page sent, for checking payloads against the contract. */
const calls: Array<{
  readonly method: string;
  readonly computer: string;
  readonly input: unknown;
}> = [];
Object.assign(window, { __calls: calls, __commands: dispatchedCommands });

let homeIsOff = false;
const homeWentOff = Deferred.makeUnsafe<never, ConnectionTransientError>();
const unreachable = () =>
  new ConnectionTransientError({ reason: "network", detail: "The computer did not answer." });
Object.assign(window, {
  __setOffline(off: boolean) {
    homeIsOff = off;
    if (off) Effect.runSync(Deferred.fail(homeWentOff, unreachable()));
  },
});
const driver = {
  ...fakeDriver,
  connect: (entry: Parameters<typeof fakeDriver.connect>[0]) => {
    const id = entry.target.environmentId;
    if (id === HOME && homeIsOff) return Effect.fail(unreachable());
    const [label, machine] = LABELS[id] ?? [id, "desktop"];
    const named = <Config extends { readonly environment: object }>(config: Config) => ({
      ...config,
      environment: {
        ...config.environment,
        environmentId: id,
        label,
        platform: { os: "darwin", arch: "arm64", machine },
        capabilities: {
          ...("capabilities" in config.environment
            ? (config.environment.capabilities as object)
            : {}),
          voiceTranscription: true,
          vibebossDemoStatus: true,
          vibebossDemoVersions: true,
          vibebossDemoTenSlots: true,
        },
      },
    });
    return fakeDriver.connect(entry).pipe(
      Effect.map((lease) => ({
        ...lease,
        prepared: { ...lease.prepared, label },
        session: {
          ...lease.session,
          initialConfig: lease.session.initialConfig.pipe(Effect.map(named)),
          subscribeServerConfig: () =>
            lease.session
              .subscribeServerConfig()
              .pipe(
                Stream.map((event) =>
                  event.type === "snapshot" ? { ...event, config: named(event.config) } : event,
                ),
              ),
          ...(id === HOME ? { closed: Deferred.await(homeWentOff) } : {}),
        },
      })),
    );
  },
};
// A module cannot be replaced here as tests do, so its layer builds the sample one instead.
Object.assign(Driver.layer, {
  build: (Layer.succeed(Driver.ConnectionDriver, driver as never) as unknown as { build: unknown })
    .build,
});

const answer = (method: string, reply: (input: never, id: EnvironmentId) => unknown) =>
  void answerRpc(method, (input, id) => {
    if (!method.toLowerCase().includes("subscribe")) {
      calls.push({ method, computer: LABELS[id]?.[0] ?? id, input });
    }
    return reply(input, id);
  });
const live = <A,>(first: (id: EnvironmentId) => ReadonlyArray<A>) => {
  const queues = new Map<string, Queue.Queue<A>>();
  return {
    push: (id: string, event: A) => {
      const queue = queues.get(id);
      if (queue) Effect.runSync(Queue.offer(queue, event));
    },
    subscribe: (_input: never, id: EnvironmentId) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const queue = yield* Queue.unbounded<A>();
          yield* Queue.offerAll(queue, first(id));
          queues.set(id, queue);
          return Stream.fromQueue(queue);
        }),
      ),
  };
};

function answerTaskCards({ cards = [], thread }: ChatState) {
  const own = new Map(cards.map((placed) => [placed.card.id as string, placed]));
  const events = live<TaskCardEvent>((id) => [
    {
      kind: "snapshot",
      cards: cards.filter((placed) => placed.environmentId === id).map(({ card }) => card),
      threads:
        thread?.choice && id === WORK
          ? [{ threadId: ThreadId.make(thread.id), cardIds: [], choice: thread.choice }]
          : [],
      settledBefore: null,
    } as TaskCardEvent,
  ]);
  const change =
    (over: (card: TaskCard, input: never) => Partial<TaskCard>) =>
    (input: { readonly id: string }) =>
      Effect.sync(() => {
        const placed = own.get(input.id);
        if (!placed) throw new Error(`No card ${input.id}`);
        const card = {
          ...placed.card,
          ...over(placed.card, input as never),
          revision: placed.card.revision + 1,
        } as TaskCard;
        own.set(input.id, { ...placed, card });
        events.push(placed.environmentId, { kind: "changed", cards: [card] });
        return card;
      });
  answer(WS_METHODS.vibebossTaskCardsSubscribe, events.subscribe);
  answer(WS_METHODS.vibebossTaskCardsGet, ({ id }: { id: string }) =>
    own.has(id) ? Effect.succeed(own.get(id)!.card) : Effect.never,
  );
  answer(WS_METHODS.vibebossTaskCardsSettings, () => Effect.succeed(DEFAULT_TASK_CARD_SETTINGS));
  answer(
    WS_METHODS.vibebossTaskCardsDispatch,
    change(({ id }) => ({ ...justSent(id), status: "running", idea: null })),
  );
  answer(
    WS_METHODS.vibebossTaskCardsAnswer,
    change(() => ({ status: "running", ask: null })),
  );
  answer(
    WS_METHODS.vibebossTaskCardsMove,
    change((_card, { to }: { to: string }) =>
      to === "recall" ? { status: "idea" } : { status: "running", waiting: null },
    ),
  );
  answer(
    WS_METHODS.vibebossTaskCardsPullRequest,
    change(() => ({ activity: "merging" })),
  );
  answer(
    WS_METHODS.vibebossTaskCardsFollow,
    change((_card, { followed }: { followed: boolean }) => ({ followed })),
  );
  for (const method of ["Comment", "Rework", "SetAsk", "Undo", "SaveIdea"] as const) {
    answer(
      WS_METHODS[`vibebossTaskCards${method}`],
      change(() => ({})),
    );
  }
  answer(
    WS_METHODS.vibebossTaskCardsMarkRead,
    change(() => ({ unread: false })),
  );
  let rows = 100;
  answer(
    WS_METHODS.vibebossTaskCardsActOnRecord,
    ({ action }: { action: { kind: string; cards: ReadonlyArray<{ id: string }> } }) => {
      if (action.kind !== "sent") return Effect.never;
      return Effect.sync(() => {
        rows += 1;
        const item = sentRow(
          action.cards.flatMap(({ id }) => own.get(id) ?? []),
          `sent-${rows}`,
          rows,
        );
        pushThreadEvent({
          id: `event-${rows}`,
          type: "turn-item.updated",
          threadId: superAgentThreadId,
          occurredAt: item.updatedAt,
          payload: item,
        } as never);
        return item.type === "task_card" ? item.record : null;
      });
    },
  );
  answer(WS_METHODS.vibebossTaskCardsThreadChoice, () => Effect.never);
}

/** How long each step of the first memory takes in the approved demo. */
const SETUP_STEPS_MS = [1100, 900, 900, 1700, 2100];

function answerSuperAgent({
  handover,
  toolsMissing,
  moving,
  host: runsOn,
  setup: visit = { ...setupAfter(5), entered: true },
}: ChatState) {
  const start = runsOn === "work" ? WORK : (HOME as EnvironmentId);
  let host = { environmentId: start, label: LABELS[start]![0] };
  let modelSelection = MODEL as never;
  let phase = handover;
  let setup = visit;
  const read = (id: EnvironmentId): SuperAgentState => ({
    revision: 1,
    host: {
      ...host,
      epoch: host.environmentId === HOME ? 1 : 2,
      claimedAt: "2026-12-20T01:00:00.000Z",
    },
    setup,
    projectId: id === host.environmentId ? superAgentProjectId : null,
    threadId: id === host.environmentId ? superAgentThreadId : null,
    modelSelection,
    drivers: [
      {
        providerInstanceId: MODEL.instanceId,
        driver: "claudeAgent",
        label: "Claude",
        available: true,
      },
    ],
    robot: "crown",
    robotChosen: true,
    autoStart: DEFAULT_SUPER_AGENT_AUTO_START,
    level: superAgentLevel([]),
    ...(phase ? { handover: { to: "公司电脑", phase } } : {}),
    ...(toolsMissing ? { toolsMissing } : {}),
  });
  const events = live<SuperAgentState>((id) => [read(id)]);
  const changed = (id: EnvironmentId) =>
    Effect.sync(() => {
      for (const each of [HOME, WORK]) events.push(each, read(each as EnvironmentId));
      return read(id);
    });
  answer(WS_METHODS.vibebossSuperAgentSubscribe, events.subscribe);
  if (moving) {
    // Refuses the first message, then moves: ?end=failed stays, ?again refuses the second one too.
    let refused = 0;
    answer(
      ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
      (command: { type: string; commandId: CommandId }, id) =>
        Effect.gen(function* () {
          if (command.type !== "message.dispatch") return { sequence: 99 };
          refused += 1;
          if (refused > (query.has("again") ? 2 : 1)) return { sequence: 99 };
          if (refused === 1) {
            phase = "preparing";
            yield* changed(id);
            const end = Effect.suspend(() => {
              if (query.get("end") === "failed") phase = "failed";
              else {
                phase = undefined;
                host = { environmentId: WORK, label: "公司电脑" };
              }
              return changed(id);
            });
            yield* end.pipe(Effect.delay("1500 millis"), Effect.forkDetach);
          }
          return yield* new OrchestrationV2DispatchCommandError({
            commandId: command.commandId,
            commandType: command.type,
            message: "正在更换 Super Agent 主机，请在切换完成后重发。",
            code: "super_agent_handover",
          });
        }),
    );
  }
  const goOn = (id: EnvironmentId) => {
    const steps = setup.finished.length;
    setTimeout(() => {
      setup = setupAfter(steps + 1);
      Effect.runSync(changed(id));
      if (setup.phase === "running") goOn(id);
    }, SETUP_STEPS_MS[steps]);
  };
  answer(WS_METHODS.vibebossSuperAgentSetup, ({ action }: { action: "start" | "enter" }, id) => {
    if (query.has("refuse"))
      return Effect.fail(new SuperAgentError({ code: "failed", detail: "" }));
    if (action === "enter") setup = { ...setup, entered: true };
    else {
      setup = setupAfter(setup.finished.length);
      goOn(id);
    }
    return changed(id);
  });
  answer(WS_METHODS.vibebossSuperAgentOpen, (_input, id) => changed(id));
  answer(WS_METHODS.vibebossSuperAgentConfigure, (input: { modelSelection?: never }, id) => {
    if (input.modelSelection) modelSelection = input.modelSelection;
    return changed(id);
  });
  answer(WS_METHODS.vibebossSuperAgentClaimHost, (_input, id) => {
    host = { environmentId: id, label: LABELS[id]?.[0] ?? id };
    return changed(id);
  });
  const profile = {
    revision: "3",
    level: superAgentLevel([]),
    finishedCards: 0,
    knownDays: 1,
    words: [],
    chapters: { manner: [], about: [], story: [] },
  };
  answer(WS_METHODS.vibebossSuperAgentProfile, () => Effect.succeed(profile));
  answer(WS_METHODS.vibebossSuperAgentUndoPassage, () => Effect.succeed(profile));
  answer(WS_METHODS.vibebossSuperAgentCitation, ({ id }: { id: string }) =>
    id === "lost"
      ? Effect.fail(new SuperAgentError({ code: "not_found", detail: "" }))
      : Effect.succeed({
          id,
          text: id === "m1" ? "合并和发版要分开问我，别一起做了" : "攒几个改动再一起发版",
          source: "VibeBoss",
          at: "2026-12-20T01:00:00.000Z",
        }),
  );
}

/** What was handed in, by the draft of the prototype it shows. */
const DRAFTS = [
  { shows: "skill:1", title: "按用途分组", agent: "claude", seq: 2 },
  { shows: "skill:2", title: "先搜再看", agent: "codex", seq: 2 },
  { shows: "skill:3", title: "常用的放最前", agent: "antigravity", seq: 1 },
  { shows: "web2:1", title: "页脚入口", agent: "claude", seq: 1 },
] as const;
const DRAFT_IDS = DRAFTS.map((_, index) => versionIdOf(index + 1));

/** Leads have their drafts in their own panel; the Super Agent's starts empty. */
function answerDemos({ cards = [] }: ChatState) {
  const layouts = new Map<string, Record<string, unknown>>();
  const versionsOf = (threadId: string) => {
    const own = cards.find(({ card }) => card.leadThreadId === threadId)?.card;
    if (!own) return [];
    return DRAFTS.flatMap(({ shows, ...draft }, index) =>
      shows.startsWith("web2") === (own.id === "web2")
        ? [
            {
              ...draft,
              id: DRAFT_IDS[index]!,
              authorId: null,
              agentKind: draft.agent,
              draftNumber: Number(shows.split(":")[1]),
              submittedAt: "2026-12-23T01:00:00.000Z",
              thumbnail: "ready",
              thumbnailPath: `thumbnails/${shows.replace(":", "-")}.webp`,
              taskCardId: own.id,
            },
          ]
        : [],
    );
  };
  const read = (threadId: string) =>
    layouts.get(threadId) ?? {
      layoutRevision: 1,
      libraryRevision: 1,
      metadataRevision: 1,
      versionCount: versionsOf(threadId).length,
      slotCount: 3,
      slots: versionsOf(threadId).map((version, index) => ({
        ...version,
        slot: index + 1,
        versionId: version.id,
        status: {
          agent: version.agent,
          agentKind: version.agentKind,
          progress: 100,
          waiting: false,
          failed: false,
          title: version.title,
          version: version.id,
        },
      })),
      extraSlots: [],
      externalSlots: [],
    };
  const queues = new Map<string, Queue.Queue<unknown>>();
  answer(WS_METHODS.vibebossDemoSubscribe, ({ threadId }: { threadId: string }) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const queue = yield* Queue.unbounded<unknown>();
        yield* Queue.offer(queue, read(threadId));
        queues.set(threadId, queue);
        return Stream.fromQueue(queue);
      }),
    ),
  );
  answer(WS_METHODS.vibebossDemoVersions, ({ threadId }: { threadId: string }) =>
    Effect.succeed({ libraryRevision: 1, versions: versionsOf(threadId) }),
  );
  answer(
    WS_METHODS.vibebossDemoArrange,
    ({
      threadId,
      externalSlots = [],
      extraSlots = [],
    }: {
      threadId: string;
      externalSlots?: ReadonlyArray<unknown>;
      extraSlots?: ReadonlyArray<unknown>;
    }) =>
      Effect.sync(() => {
        const before = read(threadId) as { layoutRevision: number };
        const snapshot = {
          ...before,
          layoutRevision: before.layoutRevision + 1,
          slotCount: 3 + extraSlots.length,
          externalSlots,
        };
        layouts.set(threadId, snapshot);
        const queue = queues.get(threadId);
        if (queue) Effect.runSync(Queue.offer(queue, snapshot));
        return { status: "applied", snapshot };
      }),
  );
}
/** The prototype's page or picture of a draft; null for any other file. */
const draftFile = (path: string) => {
  const picture = /thumbnails\/(.+)$/u.exec(path)?.[1];
  if (picture) return `/dev/demo-panel-thumbnails/${picture}`;
  const shows = DRAFTS[DRAFT_IDS.findIndex((id) => path.includes(id))]?.shows;
  if (!shows) return null;
  return `/dev/demo-panel-draft.html?draft=${shows}&scheme=${query.get("theme") ?? "light"}`;
};

const ICON_PATH = "/api/assets/icon/vibeboss.png";

/** Knowledge is set up and voice input is ready, so the composer offers both. */
const SPEECH = {
  supported: true,
  state: "ready",
  modelId: "small",
  model: "small",
  size: 1,
  supportsStreaming: false,
  supportsTranslation: false,
  acceleration: "auto",
  benchmarkTier: "accelerated",
  modelUnloadTimeout: "never",
  gpuDevices: [],
};
function answerKnowledge() {
  let selection: VibeBossKnowledgeSelection = { enabled: true, categories: ["产品", "工作"] };
  const read = () => ({
    available: true,
    selection,
    isProjectDefault: false,
    categories: ["产品", "工作", "视频"],
    cloudLibraries: [],
  });
  answer(WS_METHODS.vibebossKnowledgeGetSelection, () => Effect.sync(read));
  answer(
    WS_METHODS.vibebossKnowledgeSetSelection,
    (input: { selection: VibeBossKnowledgeSelection }) =>
      Effect.sync(() => {
        selection = input.selection;
        return read();
      }),
  );
}

const PROVIDER = {
  instanceId: MODEL.instanceId,
  driver: "claudeAgent",
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-12-23T01:00:00.000Z",
  models: [
    ["haiku", "Haiku 5.5"],
    ["sonnet", "Sonnet 5.6"],
    ["opus", "Opus 5.6"],
  ].map(([slug, name]) => ({
    slug,
    name,
    isCustom: false,
    capabilities: {
      optionDescriptors: [
        {
          id: "effort",
          label: "Reasoning",
          type: "select",
          options: [
            { id: "low", label: "Low" },
            { id: "medium", label: "Medium" },
            { id: "high", label: "High" },
          ],
        },
      ],
    },
  })),
};

const LATEST_LAST = ["Tripplanner", "VibeBoss", "EchoInk"];

async function openState(chosen: ChatState) {
  const { thread } = chosen;
  const others = (chosen.cards ?? []).flatMap(({ card }) =>
    card.leadThreadId && card.leadThreadId !== thread?.id
      ? [chatThread(card.leadThreadId, card.title, [{ you: card.title }])]
      : [],
  );
  const asks = (fake: ReturnType<typeof chatThread>) =>
    thread?.approval === undefined ? fake : withApproval(fake, thread.approval);
  installFakeEnvironment(
    [
      superAgentThread(chosen),
      ...others,
      ...(thread
        ? [
            asks(
              chatThread(thread.id, thread.title, thread.said, {
                running: chosen.running,
                subagents: helpers(thread.id, thread.team ?? []),
                projectId: chosen.cards?.[0]?.card.projectId ?? PROJECTS[0]!.id,
                ...(thread.parent
                  ? {
                      delegatedFrom: {
                        environmentId: WORK,
                        threadId: ThreadId.make(thread.parent),
                        taskCard: chosen.cards?.[0]?.card.number,
                      } as never,
                    }
                  : {}),
              }),
            ),
          ]
        : []),
    ],
    {
      acceptCommands: true,
      providers: [PROVIDER],
      extraProjects: PROJECTS.map((project) => ({
        ...project,
        // The order the guide of the approved demo names them in.
        updatedAt: `2026-12-${LATEST_LAST.indexOf(project.title) + 20}T01:00:00.000Z`,
      })),
    },
  );
  // Speech and project icons come over plain HTTP, which the fake environment leaves out.
  const fakeFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const { pathname } = new URL(
      input instanceof Request ? input.url : String(input),
      location.href,
    );
    if (pathname === "/api/voice/status") return Response.json(SPEECH);
    if (pathname === ICON_PATH) return fakeFetch("/icon-192x192.png");
    return fakeFetch(input, init);
  };
  answer(
    WS_METHODS.assetsCreateUrl,
    ({ resource }: { resource: { cwd?: string; path?: string } }) => {
      const draft = draftFile(resource.path ?? "");
      const relativeUrl = draft
        ? new URL(draft, location.href).href
        : resource.cwd?.endsWith("/VibeBoss")
          ? ICON_PATH
          : null;
      return relativeUrl === null
        ? Effect.never
        : Effect.succeed({ relativeUrl, expiresAt: Date.now() + 3_600_000 });
    },
  );
  answerTaskCards(chosen);
  answerSuperAgent(chosen);
  answerKnowledge();
  answerDemos(chosen);

  const [{ AppRoot }, { getRouter }, settings, { appAtomRegistry }, { environmentCatalog }, theme] =
    await Promise.all([
      import("../src/AppRoot"),
      import("../src/router"),
      import("../src/hooks/useSettings"),
      import("../src/rpc/atomRegistry"),
      import("../src/connection/catalog"),
      import("../src/hooks/useTheme"),
    ]);
  settings.__setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    // The art behind the send button only marks development builds.
    environmentIdentificationMode: "none",
  });
  theme.refreshTheme();
  await runAtomCommand(
    appAtomRegistry,
    environmentCatalog.register,
    new BearerConnectionRegistration({
      target: new BearerConnectionTarget({
        environmentId: HOME as EnvironmentId,
        label: "主电脑",
        connectionId: "bearer:home",
      }),
      profile: new BearerConnectionProfile({
        connectionId: "bearer:home",
        environmentId: HOME as EnvironmentId,
        label: "主电脑",
        httpBaseUrl: "http://home.test",
        wsBaseUrl: "ws://home.test",
      }),
      credential: new BearerConnectionCredential({ token: "token" }),
    }),
  );
  const path = query.get("path") ?? (thread ? `/${WORK}/${thread.id}` : "/super-agent");
  const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
  Object.assign(window, { __router: router });
  await router.load();
  if (chosen.panel ?? query.has("panel")) {
    const { useRightPanelStore } = await import("../src/rightPanelStore");
    const threadId = thread ? ThreadId.make(thread.id) : superAgentThreadId;
    const environmentId = thread || chosen.host === "work" ? WORK : (HOME as EnvironmentId);
    useRightPanelStore.getState().open({ environmentId, threadId }, "super-workstation");
  }
  if (chosen.draft !== undefined) {
    const { useComposerDraftStore } = await import("../src/composerDraftStore");
    const environmentId = HOME as EnvironmentId;
    useComposerDraftStore
      .getState()
      .setPrompt({ environmentId, threadId: superAgentThreadId }, chosen.draft);
  }
  createRoot(document.getElementById("root")!).render(<AppRoot router={router} />);
  if (chosen.offline) {
    await new Promise((resolve) => setTimeout(resolve, 900));
    (window as unknown as { __setOffline: (off: boolean) => void }).__setOffline(true);
  }
}

localStorage.setItem(
  "t3code:voice-audio-grant:v1",
  JSON.stringify({ id: "dev", destination: { kind: "environment", environmentId: WORK } }),
);
localStorage.setItem("t3code:theme", query.get("theme") ?? "light");
void setLocale(query.get("lang") ?? "zh").then(async () => {
  if (state) {
    await openState(state);
    document.documentElement.dataset.ready = "true";
    return;
  }
  createRoot(document.getElementById("root")!).render(
    <ul className="h-dvh columns-3 overflow-auto p-6">
      {Object.keys(CHAT_STATES).map((each) => (
        <li key={each}>
          <a className="hover:underline" href={`?state=${each}`}>
            {each}
          </a>
        </li>
      ))}
    </ul>,
  );
});
