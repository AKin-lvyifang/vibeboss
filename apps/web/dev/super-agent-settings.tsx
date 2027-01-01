// Development only: draws the Super Agent's settings, the host switch and the offline bar from
// sample data, to compare with the approved design. Not a build input.
// Open /dev/super-agent-settings.html?state=5a&theme=dark. Clicks change the sample data.
/// <reference types="vite-plus/client" />
import "./super-agent-settings.gt";
import "@fontsource-variable/inter";
import "../src/index.css";

import { RegistryContext } from "@effect/atom-react";
import { patchTaskCardSettings } from "@t3tools/client-runtime/vibeboss-super-agent";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_SUPER_AGENT_AUTO_START } from "@t3tools/contracts/vibebossSuperAgent";
import {
  DEFAULT_TASK_CARD_SETTINGS,
  type TaskCardSettings,
} from "@t3tools/contracts/vibebossTaskCards";
import { createModelSelection } from "@t3tools/shared/model";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
  useLocation,
} from "@tanstack/react-router";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { GTProvider, setLocale, useGT } from "gt-react";
import { type ReactNode, useState } from "react";
import { createRoot } from "react-dom/client";

import { SettingsGroup } from "../src/components/settings/SettingsGroup";
import { SettingsSidebarNav } from "../src/components/settings/SettingsSidebarNav";
import { SidebarVibeBossNav } from "../src/components/sidebar/SidebarChrome";
import { SharedTooltipProvider } from "../src/components/ui/shared-tooltip";
import { Sidebar, SidebarProvider, SidebarTrigger } from "../src/components/ui/sidebar";
import { toastManager, ToastProvider } from "../src/components/ui/toast";
import { RolesSection } from "../src/components/vibeboss/RolesSection";
import { superAgentWaitingCountAtom } from "../src/components/vibeboss/superAgent/superAgentState";
import { HostOfflineBar } from "../src/components/vibeboss/superAgent/HostOfflineBar";
import { AutoStartRowView } from "../src/components/vibeboss/superAgent/settings/AutoStartRow";
import { GlobalMemoryRow } from "../src/components/vibeboss/superAgent/settings/GlobalMemoryRow";
import {
  type HostSettingsRow,
  HostSettingsView,
} from "../src/components/vibeboss/superAgent/settings/HostSettings";
import { PHONE_MARGINS } from "../src/components/vibeboss/superAgent/settings/parts";
import { SuperAgentSettingsView } from "../src/components/vibeboss/superAgent/settings/SuperAgentSettings";
import { TaskCardSettingsView } from "../src/components/vibeboss/superAgent/settings/TaskCardSettings";
import type { SuperAgentConfig } from "../src/components/vibeboss/superAgent/settings/useSuperAgentConfig";
import { WaitingCount } from "../src/components/vibeboss/superAgent/SuperAgentWaitingCount";
import { TaskWaitingMark } from "../src/components/vibeboss/superAgent/TaskWaitingMark";
import { VibeBossRail } from "../src/components/vibeboss/VibeBossRail";
import { WorkspacePageContainer } from "../src/components/WorkspacePageContainer";
import { refreshTheme } from "../src/hooks/useTheme";
import { appAtomRegistry } from "../src/rpc/atomRegistry";

const query = new URLSearchParams(location.search);
const state = query.get("state") ?? "";
const rest = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const press = (label: string, index = 0) =>
  [...document.querySelectorAll<HTMLElement>("button, [role=switch]")]
    .filter((button) => (button.ariaLabel ?? button.textContent ?? "").includes(label))
    .at(index)
    ?.click();

const HOME = EnvironmentId.make("home");
const WORK = EnvironmentId.make("work");
const LABELS: Readonly<Record<string, string>> = { [HOME]: "主电脑", [WORK]: "公司电脑" };
const CLAUDE = ProviderInstanceId.make("claudeAgent");
const OTHER = ProviderInstanceId.make("codex");

const model = (slug: string, name: string, isDefault = false) => ({
  slug,
  name,
  isDefault,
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
          { id: "xhigh", label: "Extra High" },
        ],
      },
    ],
  },
});
const PROVIDERS = [
  {
    instanceId: CLAUDE,
    models: [
      model("haiku", "Haiku 5.5"),
      model("sonnet", "Sonnet 5.6", true),
      model("opus", "Opus 5.6"),
    ],
  },
] as unknown as ReadonlyArray<ServerProvider>;

/** Why the sample settings cannot be changed. */
const LOCKED: Readonly<Record<string, string>> = {
  没权限: "这个连接没有权限改那台电脑的设置。",
  版本太旧: "先更新主电脑上的 VibeBoss。",
  主机离线: "主电脑离线。",
};
const variant = state.split("-")[1] ?? "";
const locked = LOCKED[variant];
const fails = variant === "没保存上";
const slow = variant === "保存中";

const failed = () =>
  void toastManager.add({
    type: "error",
    title: "没保存上",
    description: "这台电脑还不支持，更新后再试",
  });

function useConfig(): SuperAgentConfig {
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState({
    modelSelection: createModelSelection(
      CLAUDE,
      state === "5b" ? "opus" : state === "15b" ? "haiku" : "sonnet",
      [{ id: "effort", value: state === "5b" ? "high" : state === "15b" ? "medium" : "low" }],
    ),
    autoStart: {
      ...DEFAULT_SUPER_AGENT_AUTO_START,
      enabled: ["6b", "6c", "14b", "14c"].includes(state),
      ...(state === "6c" || state === "14c" ? { fromHour: 21 } : {}),
    },
  });
  return {
    computer:
      state === "5c" ? { label: "公司电脑", kind: "laptop" } : { label: "主电脑", kind: "desktop" },
    drivers: [
      { providerInstanceId: CLAUDE, driver: "claudeAgent", label: "Claude", available: true },
      {
        providerInstanceId: OTHER,
        driver: "codex",
        label: "Codex",
        available: false,
        note: "没登录",
      },
    ],
    providers: PROVIDERS,
    ...saved,
    modelSelection: variant === "没用过" ? null : saved.modelSelection,
    loading: variant === "正在读",
    locked,
    saving,
    save: async (patch) => {
      setSaving(true);
      await rest(slow ? 60_000 : 250);
      setSaving(false);
      if (fails) return failed();
      setSaved((before) => ({ ...before, ...patch }));
    },
  };
}

const PROJECT_NAMES = [
  "VibeBoss",
  "EchoInk",
  "EchoInk 官网",
  "VibeBoss 官网",
  "Tripplanner",
  "视频",
];

function TaskCardPage() {
  const [settings, setSettings] = useState<TaskCardSettings>(() =>
    patchTaskCardSettings(DEFAULT_TASK_CARD_SETTINGS, {
      kind: "gate",
      projectId: ProjectId.make("EchoInk"),
      gate: "merge",
      size: "medium",
      ask: false,
    }),
  );
  const [saving, setSaving] = useState(false);
  const save = async (next: TaskCardSettings) => {
    const before = settings;
    setSettings(next);
    setSaving(true);
    await rest(slow ? 60_000 : 250);
    setSaving(false);
    if (!fails) return;
    setSettings(before);
    failed();
  };
  return (
    <TaskCardSettingsView
      settings={settings}
      projects={PROJECT_NAMES.map((name) => ({
        key: name,
        name,
        projectId: ProjectId.make(name),
        settings,
      }))}
      locked={locked}
      saving={saving}
      actions={{
        setGate: (project, gate, size, ask) =>
          void save(
            patchTaskCardSettings(settings, {
              kind: "gate",
              projectId: project === null ? null : ProjectId.make(project),
              gate,
              size,
              ask,
            }),
          ),
        resetProject: (project) =>
          void save(
            patchTaskCardSettings(settings, {
              kind: "resetProject",
              projectId: ProjectId.make(project),
            }),
          ),
        setDirectCards: (directCards) =>
          void save(patchTaskCardSettings(settings, { kind: "directCards", directCards })),
        setRetries: (retries) =>
          void save(patchTaskCardSettings(settings, { kind: "retries", retries })),
      }}
    />
  );
}

function HostPage() {
  const gt = useGT();
  const [host, setHost] = useState<EnvironmentId | null>(
    variant === "没用过" || variant === "只有一台" ? null : state === "10c" ? WORK : HOME,
  );
  const [moving, setMoving] = useState<EnvironmentId | null>(variant === "切换中" ? WORK : null);
  const offline = state === "10b" || state === "10c";
  const computer = (environmentId: EnvironmentId, kind: "desktop" | "laptop"): HostSettingsRow => ({
    environmentId,
    kind,
    label: LABELS[environmentId]!,
    status: offline && environmentId === HOME ? "offline" : "online",
    locked: offline && environmentId === HOME ? "主电脑离线。" : locked,
  });
  const move = async (to: HostSettingsRow) => {
    setMoving(to.environmentId);
    await rest(600);
    setMoving(null);
    setHost(to.environmentId);
    toastManager.add({
      type: "success",
      title: gt`The Super Agent now runs on ${{ computer: to.label }}`,
      timeout: 5000,
    });
  };
  return (
    <HostSettingsView
      section={{ title: gt`Environments` }}
      computers={
        variant === "只有一台"
          ? [computer(WORK, "laptop")]
          : [computer(HOME, "desktop"), computer(WORK, "laptop")]
      }
      here={WORK}
      host={host === null ? null : { environmentId: host, label: LABELS[host]! }}
      moving={moving}
      problem={variant === "没换成" ? "公司电脑" : undefined}
      onMakeHost={(to) => void move(to)}
    />
  );
}

const ROLES = {
  enabled: true,
  sharedRules: "",
  leadRules: "",
  lead: { providerInstanceId: CLAUDE, model: "", effort: "", note: "每件任务的负责人" },
  members: [],
} as unknown as Parameters<typeof RolesSection>[0]["config"];

function RolesPage() {
  return <RolesSection superAgent={useConfig()} config={ROLES} update={() => {}} />;
}

function BarPage() {
  const [finding, setFinding] = useState(state === "12b");
  return (
    <div className="mx-auto mt-auto w-full max-w-[640px] p-4">
      <HostOfflineBar
        host="主电脑"
        next={variant === "没有别的" ? null : "公司电脑"}
        finding={finding}
        onSwitch={() => setFinding(!finding)}
      />
      <div className="h-28 rounded-2xl border bg-card" />
    </div>
  );
}

const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
const SOON = inDays(2);
const LATER = inDays(20);

function SmallParts() {
  return (
    <SettingsGroup divided={false} className="flex flex-wrap items-center gap-8 p-6">
      {[0, 1, 4, 12, 120].map((count) => (
        <WaitingCount key={count} count={count} />
      ))}
      <TaskWaitingMark until={SOON} />
      <TaskWaitingMark until={LATER} />
      <TaskWaitingMark until="" />
    </SettingsGroup>
  );
}

function SuperAgentPage() {
  return (
    <SuperAgentSettingsView
      config={useConfig()}
      onOpen={(page) => void toastManager.add({ type: "info", title: page })}
    />
  );
}
function AutoStartPage() {
  return <AutoStartRowView config={useConfig()} />;
}
function MemoryPage() {
  return (
    <SettingsGroup>
      <GlobalMemoryRow />
    </SettingsGroup>
  );
}

/** The real rail, settings list and phone drawer, with a set number of tasks waiting. */
const SHELLS: Readonly<Record<string, readonly [path: string, waiting: number]>> = {
  "1a": ["/super-agent", 4],
  "1b": ["/super-agent", 0],
  "1c": ["/today", 4],
  "1d": ["/super-agent", 12],
  "3a": ["/settings/super-agent", 4],
  "3b": ["/settings/task-cards", 4],
  "21b": ["/super-agent", 4],
};
/** The app's registry with a set number in place of the count that needs a server. */
const registryWith = (waiting: number): AtomRegistry.AtomRegistry => {
  const fixed = Atom.make(waiting);
  const swap = <A,>(atom: Atom.Atom<A>) =>
    atom === (superAgentWaitingCountAtom as unknown) ? (fixed as unknown as Atom.Atom<A>) : atom;
  return Object.assign(Object.create(appAtomRegistry) as AtomRegistry.AtomRegistry, {
    get: <A,>(atom: Atom.Atom<A>) => appAtomRegistry.get(swap(atom)),
    mount: <A,>(atom: Atom.Atom<A>) => appAtomRegistry.mount(swap(atom)),
    subscribe: <A,>(atom: Atom.Atom<A>, listener: (value: A) => void, options?: object) =>
      appAtomRegistry.subscribe(swap(atom), listener, options),
  });
};
const shellRegistry = registryWith(SHELLS[state]?.[1] ?? 0);
function ShellPage() {
  const { pathname, hash } = useLocation();
  return (
    <RegistryContext.Provider value={shellRegistry}>
      <SidebarProvider defaultOpen>
        <VibeBossRail />
        <Sidebar side="left" collapsible="offcanvas" data-app-sidebar="">
          {pathname.startsWith("/settings") ? (
            <SettingsSidebarNav pathname={pathname} />
          ) : (
            <div className="p-2">
              <SidebarVibeBossNav />
            </div>
          )}
        </Sidebar>
        <main className="p-5 text-sm">
          <SidebarTrigger className="md:hidden" />
          <output>{`${pathname}${hash ? `#${hash}` : ""}`}</output>
        </main>
      </SidebarProvider>
    </RegistryContext.Provider>
  );
}

const PAGES: Readonly<Record<string, readonly [title: string, page: () => ReactNode]>> = {
  "2": ["小件", SmallParts],
  "5": ["Super Agent", SuperAgentPage],
  "6": ["Super Agent", SuperAgentPage],
  "7": ["任务卡", TaskCardPage],
  "8": ["任务卡", TaskCardPage],
  "9": ["任务卡", TaskCardPage],
  "10": ["共享与访问", HostPage],
  "11": ["共享与访问", HostPage],
  "12": ["离线条", BarPage],
  "13": ["记忆", MemoryPage],
  "14": ["定时任务", AutoStartPage],
  "15": ["分工 & 规则", RolesPage],
};
const STATES = [
  "1a 1b 1c 1d 3a 3b 21b",
  "2a 5a 5b 5c 6a 6b 6c 7a 7b 7c 8a 8b 8c 8d 9a 9b 10a 10b 10c 11a 11b 12a 12b 13a 14a 14b 14c",
  "15a 15b 5a-没权限 5a-版本太旧 5a-主机离线 5a-保存中 5a-没保存上 5a-没用过 5a-正在读 7a-没权限",
  "7a-保存中 7a-没保存上 10a-没权限 10a-切换中 10a-没换成 10a-没用过 10a-只有一台 12a-没有别的",
  "14a-没权限 15a-没权限",
]
  .join(" ")
  .split(" ");

const gate = (step: string, size: string) => press(`${size}任务，${step}`);
/** Picks from a list the way a keyboard does. */
const pick = async (trigger: string, option: string) => {
  const box = [...document.querySelectorAll<HTMLElement>("[data-slot=select-trigger]")].find(
    (item) => item.ariaLabel === trigger,
  );
  box?.focus();
  box?.click();
  await rest(350);
  [...document.querySelectorAll<HTMLElement>("[role=option]")]
    .find((element) => element.textContent?.startsWith(option))
    ?.click();
  await rest(350);
};
const PROJECT = "适用的项目";
const toEnd = () => document.querySelector("[data-body]")?.scrollTo(0, 9999);

/** What to do on the page to reach a state that is not there on opening. */
const STEPS: Readonly<Record<string, () => void | Promise<void>>> = {
  "7b": () => gate("派出前", "小"),
  "7c": async () => {
    gate("派出前", "小");
    await rest(400);
    gate("派出前", "小");
  },
  "8a": () => pick(PROJECT, "EchoInk，"),
  "8b": async () => {
    await pick(PROJECT, "EchoInk，");
    press("恢复为继承的值");
  },
  "8c": async () => {
    await pick(PROJECT, "VibeBoss");
    gate("合并", "中");
  },
  "8d": async () => {
    await pick(PROJECT, "VibeBoss");
    gate("合并", "中");
    await rest(400);
    gate("合并", "中");
  },
  "9a": toEnd,
  "9b": async () => {
    await pick("直接找项目主控时", "需确认");
    await pick("步骤失败后自动重试", "2 次");
    toEnd();
  },
  "11a": () => press("设为主机"),
  "11b": async () => {
    press("设为主机");
    await rest(300);
    press("设为主机", 1);
    await rest(700);
  },
  "5a-保存中": () => press("自动开始任务"),
  "5a-没保存上": () => press("自动开始任务"),
  "7a-保存中": () => gate("派出前", "小"),
  "7a-没保存上": () => gate("派出前", "小"),
};

/** The page sits where it does in the app, beside the rail and the sidebar. */
function DevPage() {
  const [title, Page] = PAGES[state.match(/^\d+/)?.[0] ?? ""] ?? ["", () => null];
  if (!STATES.includes(state)) {
    return (
      <ul className="h-dvh columns-3 overflow-auto p-6">
        {STATES.map((name) => (
          <li key={name}>
            <a className="hover:underline" href={`?state=${encodeURIComponent(name)}`}>
              {name}
            </a>
          </li>
        ))}
      </ul>
    );
  }
  if (state in SHELLS) {
    return (
      <GTProvider>
        <ToastProvider>
          <SharedTooltipProvider>
            <ShellPage />
          </SharedTooltipProvider>
        </ToastProvider>
      </GTProvider>
    );
  }
  return (
    <GTProvider>
      <ToastProvider>
        <SharedTooltipProvider>
          <div className="flex h-dvh bg-background text-foreground">
            <div className="w-[310px] shrink-0 border-r bg-sidebar max-md:hidden" />
            <div className="flex min-w-0 flex-1 flex-col">
              <div className="flex h-13 shrink-0 items-center border-b px-5 text-sm max-md:pl-14">
                {title}
              </div>
              {Page === BarPage ? (
                <BarPage />
              ) : (
                <div data-body className="min-h-0 flex-1 overflow-y-auto">
                  <WorkspacePageContainer
                    className={
                      Page === SuperAgentPage || Page === TaskCardPage
                        ? `gap-8 ${PHONE_MARGINS}`
                        : "gap-8"
                    }
                    width={Page === RolesPage ? "wide" : "readable"}
                  >
                    <Page />
                  </WorkspacePageContainer>
                </div>
              )}
            </div>
          </div>
        </SharedTooltipProvider>
      </ToastProvider>
    </GTProvider>
  );
}

// Toasts ask the router which thread is open.
const router = createRouter({
  routeTree: createRootRoute({ component: DevPage }),
  history: createMemoryHistory({ initialEntries: [SHELLS[state]?.[0] ?? "/"] }),
});

localStorage.setItem("t3code:theme", query.get("theme") === "dark" ? "dark" : "light");
refreshTheme();
void setLocale(query.get("lang") ?? "zh").then(async () => {
  createRoot(document.getElementById("root")!).render(<RouterProvider router={router} />);
  await rest(400);
  await STEPS[state]?.();
  await rest(350);
  document.documentElement.dataset.ready = "true";
});
