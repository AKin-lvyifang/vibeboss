// Development only: draws every state of the Super Agent's profile from sample data, to compare with
// the approved design. Not a build input. Open /dev/super-agent-profile.html?state=B4-默认&theme=dark
/// <reference types="vite-plus/client" />
import "@fontsource-variable/inter";
import "../src/index.css";

import type { SuperAgentRobot } from "@t3tools/contracts/vibebossSuperAgent";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { GTProvider, initializeGT, setLocale } from "gt-react";
import { useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";

import { SharedTooltipProvider } from "../src/components/ui/shared-tooltip";
import { toastManager, ToastProvider } from "../src/components/ui/toast";
import { PixelRobot } from "../src/components/vibeboss/superAgent/profile/PixelRobot";
import type { RobotAction } from "../src/components/vibeboss/superAgent/profile/robot";
import { SuperAgentProfileView } from "../src/components/vibeboss/superAgent/profile/SuperAgentProfile";
import { refreshTheme } from "../src/hooks/useTheme";
import catalog from "../src/i18n/translations/zh.json";
import { TaskCardScope } from "../src/components/vibeboss/taskCards/TaskCards";
import {
  archivedEntries,
  type SampleArchive,
  SAMPLE_TASK_SOURCE,
  useSampleArchive,
} from "./fixtures/taskArchive";
import { EARLIER } from "../src/components/vibeboss/superAgent/profile/StoryChapter";
import {
  CHANGES,
  failure,
  FIRST_OPEN,
  PROFILE,
  SampleHost,
  STORY,
} from "./super-agent-profile.data";
import draftCatalog from "./super-agent-profile.zh.json";

const query = new URLSearchParams(location.search);
const state = query.get("state") ?? "B1-浅色";
const theme =
  query.get("theme") ??
  { "B1-浅色": "light", "B2-白天": "light", "B1-深色": "dark", "B2-夜晚": "dark" }[state];

const rest = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const press = (selector: string, index = 0) => all(selector)[index]?.click();
const openChapter = (index: number) => press("[role=tab]", index);
const dress = async (index: number) => {
  press("button[aria-haspopup=dialog][aria-label]", 1);
  await rest(250);
  press("[aria-pressed]", index);
};
const type = (text: string) => {
  const area = document.querySelector("textarea");
  if (!area) return;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(area, text);
  area.dispatchEvent(new Event("input", { bubbles: true }));
};
const saveEdit = async (text: string) => {
  press("[data-passage='1']");
  await rest(50);
  type(text);
  await rest(50);
  press("[data-passage-editor] button", 1);
};

const host = new SampleHost(
  state === "B4-刚开始" || state.startsWith("B13-第一次打开") ? FIRST_OPEN : PROFILE,
  state === "B11-没有改动" ? [] : CHANGES,
);
if (state === "B11-很多条") {
  host.changes = Array.from({ length: 8 }, (_, round) =>
    CHANGES.map((change) => ({ ...change, id: `${change.id}/${round}`, undoable: round < 4 })),
  ).flat();
}
if (state === "B4-快升级") {
  host.push({ level: { level: 14, points: 430, target: 436 } }, 130);
}
if (state === "B9-没有任务卡") {
  const [first, ...others] = PROFILE.chapters.story;
  const { ref: _ref, ...heading } = first!.card!;
  host.profile = {
    ...PROFILE,
    chapters: { ...PROFILE.chapters, story: [{ ...first!, card: heading }, ...others] },
  };
}

if (state.startsWith("C")) {
  const story = state === "C5-空的" || state === "C7-正在读" ? [] : STORY;
  host.profile = { ...PROFILE, finishedCards: 13, chapters: { ...PROFILE.chapters, story } };
  host.live = { ...host.live, level: { level: 4, points: 73, target: 140 } };
}

/** What the third chapter holds. The states of B look at the passages that were there before. */
const ARCHIVES: Readonly<Record<string, SampleArchive>> = {
  "C3-更早的事": { shown: EARLIER },
  "C3-更早的事-翻页": { shown: EARLIER, long: true },
  "C5-空的": { empty: true },
  "C6-一台没连上": { away: true },
  "C7-正在读": { status: "loading" },
  "C7-没读到": { status: "failed" },
};
const archiveSample =
  ARCHIVES[state] ??
  (state.startsWith("C") || state === "B13-第一次打开-一起做过的事"
    ? { empty: state.startsWith("B13") }
    : { shown: EARLIER });

/** Opened as they are, or with the sample data changed above. */
const RESTING = [
  "B1-浅色",
  "B1-深色",
  "B1-跟随系统",
  "B2-白天",
  "B2-夜晚",
  "B3-空闲",
  "B4-默认",
  "B4-刚开始",
  "B4-快升级",
  "B7-我怎么做事",
  "B8-我怎么做事",
  "B12-第一张",
  "B13-正在读",
  "B13-第一次打开",
  "B13-没读到",
  "B13-主电脑不在线",
  "B13-连不上",
  "B13-只能看",
];
/** Opens the finished task with this title. */
const openCard = (title: string) =>
  all("article button[aria-expanded]")
    .find((button) => button.getAttribute("aria-label")?.includes(title))
    ?.click();
const openTask = async (index: number) => {
  openChapter(2);
  await rest(100);
  press("[role=tabpanel] button[aria-haspopup=dialog]", index);
};

const openStory = async (then?: () => void | Promise<void>) => {
  openChapter(2);
  await rest(100);
  await then?.();
};

/** What to do on the page to reach a state that is not there on opening. */
const STEPS: Readonly<Record<string, () => void | Promise<void>>> = {
  "C1-一起做过的事": () => openStory(() => openCard("会话详情加上任务卡")),
  "C1-月份菜单": () => openStory(() => press("[data-slot=menu-trigger]")),
  "C2-定过12条": () =>
    openStory(async () => {
      openCard("右侧面板定稿");
      await rest(50);
      all("article button")
        .find((button) => /^(还有|\d+ more)/.test(button.innerText))
        ?.click();
      await rest(50);
      for (const button of all("li button[aria-expanded=false]")) button.click();
      await rest(350);
      all("article:has(li button)")[0]?.scrollIntoView({ block: "start" });
    }),
  "C2-定过12条-收着": () => openStory(() => openCard("右侧面板定稿")),
  "C2-任务详情": () =>
    openStory(async () => {
      openCard("右侧面板定稿");
      await rest(50);
      all("article button")
        .find((button) => /^(任务详情|Task details)$/.test(button.innerText))
        ?.click();
    }),
  "C3-更早的事": () => openStory(() => press("section article > button")),
  "C3-更早的事-翻页": () => openStory(() => press("section article > button")),
  "C4-两台电脑": () => openStory(),
  "C5-空的": () => openStory(),
  "C6-一台没连上": () => openStory(),
  "C7-正在读": () => openStory(),
  "C7-没读到": () => openStory(),
  "B5-升级": () => host.push({ level: { level: 15, points: 11, target: 489 } }, 127),
  "B6-打开": () => press("button[aria-haspopup=dialog][aria-label]", 1),
  "B3-睡觉": () => dress(3),
  "B3-做完了": () => dress(1),
  "B6-选天线": () => dress(1),
  "B6-选耳机": () => dress(2),
  "B6-选睡帽": () => dress(3),
  "B6-选皇冠": () => dress(0),
  "B3-在想": () => press("[data-passage='0']"),
  "B7-关于你": () => openChapter(1),
  "B7-一起做过的事": () => openChapter(2),
  "B8-关于你": () => openChapter(1),
  "B8-键盘选中一段": () => all("[data-passage='1']")[0]?.focus(),
  "B9-一起做过的事": () => openChapter(2),
  "B9-没有任务卡": () => openChapter(2),
  "B9-任务卡大": () => openTask(0),
  "B9-任务卡中": () => openTask(1),
  "B9-任务卡小": () => openTask(2),
  "B10-正在改": () => press("[data-passage='1']"),
  "B10-没写字": async () => {
    press("[data-passage='1']");
    await rest(50);
    type("");
  },
  "B10-保存": () => saveEdit("拿不准你说的是哪件事，我只问一句。"),
  "B3-派活": () => saveEdit("拿不准你说的是哪件事，我只问一句。"),
  "B10-取消": async () => {
    press("[data-passage='0']");
    await rest(50);
    press("[data-passage-editor] button", 0);
  },
  "B11-打开": () => press("header button"),
  "B11-关掉": async () => {
    press("header button");
    await rest(400);
    press("[data-slot=dialog-popup] button");
  },
  "B11-没有改动": () => press("header button"),
  "B11-很多条": () => press("header button"),
  "B11-没读到": () => {
    host.fail.history = "failed";
    press("header button");
  },
  "B11-撤销最新一条": async () => {
    openChapter(2);
    press("header button");
    await rest(400);
    press("[data-slot=dialog-popup] section button");
  },
  "B11-后来又改过": async () => {
    press("header button");
    await rest(400);
    host.fail.undo = "conflict";
    press("[data-slot=dialog-popup] section button", 2);
  },
  "B12-第二张": () => openChapter(1),
  "B12-第三张": () => openChapter(2),
  "B13-第一次打开-关于你": () => openChapter(1),
  "B13-第一次打开-一起做过的事": () => openChapter(2),
  "B13-没存上": () => {
    host.fail.save = "failed";
    return saveEdit("这句没存上，字还在。");
  },
  "B13-别处改过": () => {
    host.fail.save = "conflict";
    return saveEdit("别处改过，这句还在。");
  },
  "B13-这一段不在了": () => {
    host.fail.save = "not_found";
    return saveEdit("这一段在别处删掉了，字还在。");
  },
  "B13-换款没存上": () => {
    host.fail.robot = "failed";
    return dress(1);
  },
};

function ProfileState() {
  useSyncExternalStore(host.subscribe, () => host.version);
  const [read, setRead] = useState(
    state === "B13-正在读"
      ? "loading"
      : state === "B13-没读到" || state === "B13-连不上"
        ? "failed"
        : state === "B13-主电脑不在线"
          ? "unavailable"
          : "ready",
  );
  const problem =
    read !== "failed" && read !== "unavailable"
      ? null
      : state === "B13-连不上"
        ? new Error("WebSocket is closed")
        : failure(read);
  return (
    <SuperAgentProfileView
      archive={useSampleArchive(archiveSample)}
      live={read === "ready" ? host.live : null}
      onOpenTask={(ref) => toastManager.add({ type: "info", title: `onOpenTask ${ref.id}` })}
      source={{
        allowed: state !== "B13-只能看",
        profile: {
          data: read === "ready" ? host.profile : null,
          error: problem?.message ?? null,
          failure: problem,
          isPending: read === "loading",
          refresh: () => {
            if (read === "ready") return host.push({});
            setRead("loading");
            setTimeout(() => setRead("ready"), 600);
          },
        },
        configure: host.configure,
        savePassage: host.savePassage,
        undoPassage: host.undoPassage,
        readHistory: host.readHistory,
      }}
    />
  );
}

/** Played by the sidebar, not by this page. */
const SIDEBAR_ACTIONS: Readonly<Record<string, RobotAction>> = {
  "B3-等你确认": "ask",
  "B3-出异常": "oops",
};

const ROBOTS: readonly SuperAgentRobot[] = ["crown", "antenna", "headphones", "nightcap"];
const ACTIONS: readonly RobotAction[] =
  state in SIDEBAR_ACTIONS
    ? [SIDEBAR_ACTIONS[state]!]
    : ["idle", "think", "send", "ask", "done", "oops", "sleep"];

/** Every look at every size it is used in, and every action. Click a row to play it. */
function RobotState() {
  const [round, setRound] = useState(0);
  return (
    <div className="flex h-full flex-col gap-6 overflow-auto bg-background p-6">
      {ROBOTS.map((robot) => (
        <button
          key={robot}
          type="button"
          className="flex items-end gap-4"
          onClick={() => setRound(round + 1)}
        >
          {[20, 24, 40, 80].map((size) => (
            <PixelRobot key={size} robot={robot} size={size} />
          ))}
          {ACTIONS.map((action) => (
            <PixelRobot key={action} robot={robot} size={80} play={{ action, id: round }} />
          ))}
        </button>
      ))}
    </div>
  );
}

/** An unknown name lists the known ones. */
function StateList() {
  return (
    <ul className="h-full columns-3 overflow-auto p-6">
      {["机器人", ...Object.keys(SIDEBAR_ACTIONS), ...RESTING, ...Object.keys(STEPS)]
        .sort((a, b) => a.localeCompare(b, "zh", { numeric: true }))
        .map((name) => (
          <li key={name}>
            <a className="hover:underline" href={`?state=${encodeURIComponent(name)}`}>
              {name}
            </a>
          </li>
        ))}
    </ul>
  );
}

function DevPage() {
  return (
    <GTProvider>
      <ToastProvider>
        <SharedTooltipProvider>
          <div className="flex h-dvh">
            {state === "机器人" || state in SIDEBAR_ACTIONS ? (
              <RobotState />
            ) : state in STEPS || RESTING.includes(state) ? (
              <TaskCardScope source={SAMPLE_TASK_SOURCE} archive={archivedEntries}>
                <ProfileState />
              </TaskCardScope>
            ) : (
              <StateList />
            )}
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
localStorage.setItem("t3code:theme", theme === "light" || theme === "dark" ? theme : "system");
refreshTheme();
initializeGT({
  defaultLocale: "en",
  locales: ["en", "zh"],
  loadTranslations: async (locale) => (locale === "en" ? {} : { ...catalog, ...draftCatalog }),
});
void setLocale(query.get("lang") ?? "zh").then(async () => {
  createRoot(document.getElementById("root")!).render(<RouterProvider router={router} />);
  await rest(400);
  await STEPS[state]?.();
  document.documentElement.dataset.ready = "true";
});
