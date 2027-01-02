// Development only: task cards from sample data, to compare with the approved design.
// /dev/super-agent.html?state=卡-待确认第一层&theme=dark&w=440&view=panel, tabs, chat or bar
/// <reference types="vite-plus/client" />
import "@fontsource-variable/inter";
import "../src/index.css";

import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { TaskCard } from "@t3tools/contracts/vibebossTaskCards";
import type { QuotaReading, QuotaRing } from "@t3tools/client-runtime/vibeboss-quota-rings";
import {
  EMPTY_TASK_IDEA_FILTER,
  type TaskCardEntry,
  taskCardKey,
} from "@t3tools/client-runtime/vibeboss-task-cards";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { GTProvider, initializeGT, setLocale } from "gt-react";
import { CpuIcon, FileTextIcon, FolderIcon, SquareDashedIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { createRoot } from "react-dom/client";

import { ProviderInstanceIcon } from "../src/components/chat/ProviderInstanceIcon";
import { SharedTooltipProvider } from "../src/components/ui/shared-tooltip";
import { toastManager, ToastProvider } from "../src/components/ui/toast";
import type { TaskCardCommand } from "../src/components/vibeboss/taskCards/taskCardHost";
import {
  SuperWorkstation,
  TaskCardNoticeBar,
  TaskCardScope,
  type TaskCardSource,
} from "../src/components/vibeboss/taskCards/TaskCards";
import { useTaskCardStore } from "../src/components/vibeboss/taskCards/taskCardStore";
import { TaskChatCard } from "../src/components/vibeboss/taskCards/TaskChatCard";
import { INITIAL_TASK_LIST_VIEW } from "../src/components/vibeboss/taskCards/TaskListPage";
import type { TaskStatsData } from "../src/components/vibeboss/taskCards/TaskStatsPage";
import { TaskThreadBar } from "../src/components/vibeboss/taskCards/TaskThreadBar";
import { refreshTheme } from "../src/hooks/useTheme";
import catalog from "../src/i18n/translations/zh.json";
import {
  ENVIRONMENTS,
  QUOTAS,
  sampleCards,
  TASK_CARD_STATES,
  type TaskCardState,
} from "./fixtures/taskCards";
import { SAMPLE_STATS } from "./fixtures/taskStats";
import { SamplePanelTabs } from "./fixtures/panelTabs";

const query = new URLSearchParams(location.search);
const name = query.get("state") ?? "";
const view = query.get("view") ?? "panel";
const width = Number(query.get("w") ?? 480);

const MODELS: Readonly<Record<string, string>> = {
  claudeAgent: "Opus 5.6",
  codex: "GPT-6.3 Astra",
  antigravity: "Gemini 4 Neon",
};
const MACHINES = Object.values(ENVIRONMENTS);
const rest = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** `home:id` in the sample data. */
const keyOf = (key: string) => {
  const [machine, id] = key.split(":") as [keyof typeof ENVIRONMENTS, string];
  return taskCardKey(ENVIRONMENTS[machine].id, id);
};
const PROJECTS = [
  { id: ProjectId.make("p-vibeboss"), title: "VibeBoss" },
  { id: ProjectId.make("p-echoink"), title: "EchoInk" },
  { id: ProjectId.make("p-trip"), title: "Tripplanner" },
  { id: ProjectId.make("p-echoink-site"), title: "EchoInk 官网" },
  { id: ProjectId.make("p-vibeboss-site"), title: "VibeBoss 官网" },
];
const say = (title: string) => void toastManager.add({ type: "info", title });

/** What a click makes of a card, close enough to see the list move. */
function after(card: TaskCard, command: TaskCardCommand, now: string): Partial<TaskCard> {
  const going = { status: "running", ask: null, waiting: null, updatedAt: now } as const;
  const waits = (reason: "hold" | "paused"): Partial<TaskCard> => ({
    status: "waiting",
    ask: null,
    waiting: { reason, autoStart: false },
    updatedAt: now,
  });
  switch (command.kind) {
    case "answer":
      if (command.optionId === "merge") return { ...going, activity: "merging" };
      if (command.optionId === "hold") return waits("hold");
      if (["stop", "reject"].includes(command.optionId)) return waits("paused");
      return command.optionId === "accept"
        ? { status: "done", ask: null, statusLine: "已验收", finishedAt: card.createdAt }
        : going;
    case "pullRequest":
      if (command.action === "hold") return waits("hold");
      return {
        ...going,
        ...(command.action === "merge" && { activity: "merging" as const }),
        ...(command.action === "resolve" && { activity: "resolving" as const }),
      };
    case "rework":
      return { ...going, activity: "reworking", reworkCount: card.reworkCount + 1 };
    case "dispatch":
    case "move":
      if (command.kind === "move" && command.to === "recall") return { ...going, status: "idea" };
      if (command.kind === "move" && command.to === "later") {
        return { ...waits("hold"), waiting: { reason: "user", autoStart: true } };
      }
      return going;
    case "saveIdea": {
      const { projectId, size, priority } = command.change;
      return {
        ...(size && { size }),
        ...(projectId !== undefined && {
          projectId,
          projectTitle: PROJECTS.find(({ id }) => id === projectId)?.title ?? "",
        }),
        ...(priority && card.idea && { idea: { ...card.idea, priority, priorityPinned: true } }),
      };
    }
    case "removeIdea":
      return { status: "dropped", settledAt: now };
    case "settle":
      return { settledAt: command.settled ? now : null };
    case "follow":
      return { followed: command.followed };
    case "setAsk": {
      const { target, ask } = command;
      return "gate" in target
        ? { gates: card.gates.map((one) => (one.gate === target.gate ? { ...one, ask } : one)) }
        : {
            steps: card.steps.map((step) => ({
              ...step,
              ...(step.id === target.stepId && { ask }),
              ...(step.children && {
                children: step.children.map((child) =>
                  child.id === target.stepId ? { ...child, ask } : child,
                ),
              }),
            })),
          };
    }
  }
}

const reading = (percent: number, fast: boolean, resetsAt: string): QuotaReading => ({
  percent,
  warn: fast || (percent > 0 && percent <= 10),
  resetsAt: Date.parse(resetsAt),
  minutes: null,
});
const RESETS = {
  claudeAgent: ["2026-12-23T16:10", "2026-12-24T09:00"],
  codex: ["2026-12-23T16:10", "2026-12-26T09:00"],
  antigravity: ["2026-12-23T18:00", "2026-12-27T09:00"],
} as const;
const AGENT_NAMES: Readonly<Record<string, string>> = {
  claudeAgent: "Claude",
  codex: "Codex",
  antigravity: "Antigravity",
};

function SampleStatistics(props: {
  readonly days: 7 | 30;
  readonly children: (data: TaskStatsData) => ReactNode;
}) {
  const { statsStatus: status = "ready", quotas = QUOTAS, offline } = state!;
  return props.children({
    stats: status === "ready" ? SAMPLE_STATS[props.days] : null,
    status,
    retry: () => say("retry"),
    behind:
      offline === undefined
        ? []
        : [{ label: ENVIRONMENTS[offline].label, online: false, until: "2026-12-22" }],
    quotas: (["claudeAgent", "codex", "antigravity"] as const).map((driver): QuotaRing => {
      const { session, week, fast = false } = quotas[driver];
      const [soon, late] = RESETS[driver];
      return {
        driver: ProviderDriverKind.make(driver),
        accentColor: undefined,
        session: session === null ? null : reading(session, fast, soon),
        long: week === null ? null : { ...reading(week, fast, late), kind: "weekly" },
      };
    }),
    agentName: (driver) => AGENT_NAMES[driver] ?? driver,
    agentLogo: (driver) => (
      <ProviderInstanceIcon driverKind={driver} displayName="" showBadge={false} />
    ),
    shareIcon: ({ driver }, by) =>
      driver !== undefined ? (
        <ProviderInstanceIcon
          driverKind={ProviderDriverKind.make(driver)}
          displayName=""
          size="compact"
          showBadge={false}
        />
      ) : by === "models" ? (
        <CpuIcon aria-hidden />
      ) : (
        <FileTextIcon aria-hidden />
      ),
    modelName: (model) => model,
    formatWhen: (iso) => new Date(iso).toTimeString().slice(0, 5),
    openUsage: () => say("openUsage"),
  });
}

function useSampleSource(state: TaskCardState): TaskCardSource {
  const [cards, setCards] = useState(() =>
    sampleCards(state).map((one) =>
      state.unread?.includes(one.card.id) ? { ...one, card: { ...one.card, unread: true } } : one,
    ),
  );
  const [questions, setQuestions] = useState(state.questions ?? []);
  const [offline, setOffline] = useState(state.offline);
  const isOnline = (environmentId: string) =>
    offline === undefined || ENVIRONMENTS[offline].id !== environmentId;
  // A click on a machine that is away brings it back.
  Object.assign(window, { reconnect: () => setOffline(undefined) });
  const now = Date.parse(state.now);
  const entries = cards.map(({ machine, card }): TaskCardEntry => ({
    key: taskCardKey(ENVIRONMENTS[machine].id, card.id),
    environmentId: ENVIRONMENTS[machine].id,
    online: isOnline(ENVIRONMENTS[machine].id),
    card,
  }));
  const patch = (key: string, over: Partial<TaskCard>) =>
    setCards((all) =>
      all.map((one) =>
        taskCardKey(ENVIRONMENTS[one.machine].id, one.card.id) === key
          ? { ...one, card: { ...one.card, ...over, revision: one.card.revision + 1 } }
          : one,
      ),
    );
  return {
    now,
    entries,
    questions,
    status: "ready",
    retry: () => {},
    machines: MACHINES.map(({ id, label, machine }) => ({
      environmentId: id,
      label,
      kind: machine,
      online: isOnline(id),
    })),
    details: new Map(entries.map(({ key }, index) => [key, cards[index]!.card])),
    machine: (environmentId) => {
      const { label, machine } = MACHINES.find(({ id }) => id === environmentId)!;
      return { label, kind: machine, online: isOnline(environmentId) };
    },
    projectIcon: ({ card }, className) =>
      card.projectTitle === "VibeBoss" ? (
        <img src="/apple-touch-icon.png" alt="" className={className} />
      ) : card.projectId === null && card.projectTitle === "" ? (
        <SquareDashedIcon aria-hidden className={className} />
      ) : (
        <FolderIcon aria-hidden className={className} />
      ),
    projectsOf: () => PROJECTS,
    Statistics: SampleStatistics,
    onIdeaStarted: () => say("onIdeaStarted"),
    agentIcon: (_entry, { driver }) => (
      <ProviderInstanceIcon
        driverKind={ProviderDriverKind.make(driver ?? "codex")}
        displayName=""
        size="compact"
        showBadge={false}
      />
    ),
    modelName: (_entry, { driver }) => MODELS[driver ?? ""] ?? null,
    formatWhen: (iso) => iso.slice(11, 16),
    may: () => true,
    isHere: () => false,
    writeToLead: () => false,
    openThread: (_entry, id) => say(`openThread ${id}`),
    openPullRequest: (_entry, { number }) => say(`openPullRequest #${number}`),
    openView: (_entry, target) => say(`openView ${target}`),
    send: async ({ key }, command) => {
      await rest(300);
      const card = cards[entries.findIndex((entry) => entry.key === key)]!.card;
      patch(key, after(card, command, state.now));
      return async () => patch(key, card);
    },
    settleAll: async (those) => {
      await rest(300);
      for (const { key } of those) patch(key, { settledAt: state.now });
      return async () => {
        for (const { key } of those) patch(key, { settledAt: null });
      };
    },
    answerQuestion: async (id) => {
      await rest(300);
      setQuestions((all) => all.filter((one) => one.id !== id));
    },
    markRead: ({ key }) => patch(key, { unread: false }),
  };
}

function Sample({ state }: { readonly state: TaskCardState }) {
  const source = useSampleSource(state);
  const [open, setOpen] = useState(query.get("open") !== "0");
  const shown = source.entries.filter(({ card }) => {
    const only = query.get("card");
    return only === null ? card.status !== "idea" : card.id === only;
  });
  return (
    <TaskCardScope source={source}>
      <TaskCardNoticeBar over="main" />
      <main
        className="relative min-w-0 flex-1 scrollbar-gutter-both overflow-auto bg-background p-4 max-sm:hidden data-shown:block data-shown:p-3"
        data-shown={view === "chat" || view === "bar" ? "" : undefined}
      >
        <div className="mx-auto flex flex-col gap-2" style={{ maxWidth: width }}>
          {view === "chat" &&
            shown.map((entry) => (
              <TaskChatCard
                key={entry.key}
                entry={entry}
                detail={source.details.get(entry.key) ?? null}
              />
            ))}
          {view === "bar" &&
            shown.map((entry) => (
              <TaskThreadBar
                key={entry.key}
                entry={entry}
                detail={source.details.get(entry.key) ?? null}
                open={open}
                onOpenChange={setOpen}
              />
            ))}
        </div>
      </main>
      {view === "tabs" && (
        <SamplePanelTabs sheet={window.innerWidth < 640} width={width}>
          <SuperWorkstation source={source} />
        </SamplePanelTabs>
      )}
      {view === "panel" && (
        <aside className="flex min-h-0 max-w-full border-l bg-background" style={{ width }}>
          <SuperWorkstation source={source} defaultMenuOpen={state.menuOpen ?? false} />
        </aside>
      )}
    </TaskCardScope>
  );
}

function StateList() {
  return (
    <ul className="h-full columns-3 overflow-auto p-6">
      {Object.keys(TASK_CARD_STATES).map((one) => (
        <li key={one}>
          <a className="hover:underline" href={`?state=${encodeURIComponent(one)}`}>
            {one}
          </a>
        </li>
      ))}
    </ul>
  );
}

const state = TASK_CARD_STATES[name];
if (state !== undefined) {
  useTaskCardStore.setState({
    view: {
      ...INITIAL_TASK_LIST_VIEW,
      segment: state.segment ?? "all",
      waitingOpen: state.waitingOpen ?? false,
      filter: {
        environmentId: state.environmentId ? ENVIRONMENTS[state.environmentId].id : null,
        kinds: state.kinds ?? [],
        projects: state.projects ?? [],
      },
      levels: Object.fromEntries(
        Object.entries(state.levels ?? {}).map(([key, level]) => [keyOf(key), level]),
      ),
    },
    tab: state.tab ?? "tasks",
    ideas: { filter: EMPTY_TASK_IDEA_FILTER, sort: "priority", reveal: null, ...state.ideas },
    stats: { days: 7, by: "roles", allShown: false, ...state.stats },
    details: state.details ? { key: keyOf(state.details.key), report: state.details.report } : null,
    rework: state.reworking ? { key: keyOf(state.reworking), text: state.reworkText ?? "" } : null,
    busy: new Set(
      state.sent
        ? sampleCards(state).map(({ machine, card }) =>
            taskCardKey(ENVIRONMENTS[machine].id, card.id),
          )
        : [],
    ),
  });
}

function DevPage() {
  return (
    <GTProvider>
      <ToastProvider>
        <SharedTooltipProvider>
          <div className="flex h-dvh">
            {state === undefined ? <StateList /> : <Sample state={state} />}
          </div>
        </SharedTooltipProvider>
      </ToastProvider>
    </GTProvider>
  );
}

// Toasts ask the router which thread is open.
const router = createRouter({
  routeTree: createRootRoute({ component: DevPage }),
  history: createMemoryHistory(),
});

// Nothing here reads or keeps the app's own settings.
localStorage.setItem("t3code:theme", query.get("theme") ?? "light");
refreshTheme();
initializeGT({
  defaultLocale: "en",
  locales: ["en", "zh"],
  loadTranslations: async (locale) => (locale === "en" ? {} : catalog),
});
void setLocale(query.get("lang") ?? "zh").then(async () => {
  createRoot(document.getElementById("root")!).render(<RouterProvider router={router} />);
  await rest(400);
  document.documentElement.dataset.ready = "true";
});
