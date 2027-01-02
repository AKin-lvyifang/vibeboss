import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type TaskCard,
  type TaskCardDecision,
  type TaskCardKind,
  type TaskCardSize,
  TaskCardId,
} from "@t3tools/contracts/vibebossTaskCards";
import {
  mergeEarlierProjects,
  mergeFinishedMonths,
} from "@t3tools/client-runtime/vibeboss-task-archive";
import { type TaskCardEntry, taskCardKey } from "@t3tools/client-runtime/vibeboss-task-cards";
import { useState } from "react";

import { toastManager } from "../../src/components/ui/toast";
import {
  EARLIER_PAGE,
  type TaskArchive,
} from "../../src/components/vibeboss/superAgent/profile/StoryChapter";
import type { TaskCardSource } from "../../src/components/vibeboss/taskCards/TaskCards";
import { ENVIRONMENTS } from "./taskCards";

// The approved design's own tasks and threads, under 2026-12-22-SuperAgent调研/46-Demo.

const { home, work } = ENVIRONMENTS;
const MACHINES = [work, home];
const UTC_OFFSET = 480;
const at = (day: string, hour = 9) => `${day}T${String(hour).padStart(2, "0")}:00:00+08:00`;
const iso = (day: string, hour?: number) => new Date(at(day, hour)).toISOString();

/** Newest first, each with what it took the place of. */
type Decided = readonly [
  day: string,
  text: string,
  before?: readonly (readonly [string, string])[],
];
const decisionsOf = (rows: readonly Decided[]): TaskCardDecision[] => {
  let count = 0;
  const add = (day: string, text: string, replaces?: string[]) => {
    count += 1;
    return { id: `d${count}`, at: iso(day), text, ...(replaces && { replaces }) };
  };
  return [...rows].reverse().flatMap(([day, text, before = []]) => {
    const old = [...before].reverse().map(([oldDay, oldText]) => add(oldDay, oldText));
    return [...old, add(day, text, old.length > 0 ? old.map(({ id }) => id) : undefined)];
  });
};

const PROJECTS: Readonly<Record<string, readonly [letter: string, color: string]>> = {
  VibeBoss: ["V", "#3b6fe0"],
  EchoInk: ["E", "#2f9e77"],
  "video-lab": ["视", "#c9782b"],
  "echoink-web": ["官", "#7a8699"],
};
function Tile({ name, className }: { readonly name: string; readonly className: string }) {
  const [letter, background] = PROJECTS[name] ?? ["?", "#7a8699"];
  return (
    <svg aria-hidden viewBox="0 0 15 15" className={className} style={{ background }}>
      <text x="7.5" y="10.8" textAnchor="middle" fontSize="9" fontWeight="700" fill="#fff">
        {letter}
      </text>
    </svg>
  );
}

const card = (
  machine: typeof home | typeof work,
  number: number,
  day: string,
  size: TaskCardSize,
  title: string,
  projectTitle: string,
  kind: TaskCardKind,
  pullRequest: number | null,
  statusLine: string,
  decided: readonly Decided[] = [],
): TaskCardEntry & { readonly card: TaskCard } => {
  const id = `card-${number}`;
  const steps = ["定方案", "写代码", "本地验收", "合并"].slice(0, pullRequest === null ? 3 : 4);
  const merged =
    pullRequest === null
      ? null
      : {
          host: "github.com",
          repository: "vibeboss/demo",
          number: pullRequest,
          url: `https://github.com/vibeboss/demo/pull/${pullRequest}`,
          title,
          state: "merged",
          baseBranch: "main",
          headBranch: id,
          headSha: "0000000",
          additions: 120,
          deletions: 36,
          changedFiles: 7,
          checks: null,
          conflictFiles: [],
        };
  return {
    key: taskCardKey(machine.id, id),
    environmentId: machine.id,
    online: true,
    card: {
      id,
      number,
      revision: 1,
      projectId: ProjectId.make(projectTitle),
      projectTitle,
      title,
      kind,
      size,
      status: "done",
      statusLine,
      working: [],
      reworkCount: 0,
      ask: null,
      waiting: null,
      planVersion: 1,
      provisional: false,
      asksAt: [],
      stepsDone: steps.length,
      stepsTotal: steps.length,
      stepMarks: steps.map(() => "done"),
      pullRequest: merged,
      pullRequestCount: merged === null ? 0 : 1,
      leadThreadId: ThreadId.make(`${id}-lead`),
      followed: true,
      origin: "superAgent",
      idea: null,
      unread: false,
      settledAt: iso(day, 12),
      startedAt: iso(day, 8),
      // Later numbers were finished later.
      finishedAt: new Date(Date.parse(at(day)) + number * 60_000).toISOString(),
      createdAt: iso(day, 8),
      updatedAt: iso(day, 12),
      description: statusLine,
      steps: steps.map((name, index) => ({
        id: `s${index + 1}`,
        title: name,
        state: "done",
        ask: false,
      })),
      gates: [],
      changes: [],
      decisions: decisionsOf(decided),
      qa: null,
      report: null,
      picks: [],
      grants: [],
      roles: [],
      lead: { driver: "claudeAgent", model: "claude-opus-5-6", running: false },
      pullRequests: merged === null ? [] : [merged],
    } as unknown as TaskCard,
  };
};

const CARDS = [
  card(
    work,
    58,
    "2027-01-02",
    "small",
    "有没看的回复时，左侧图标亮蓝点",
    "VibeBoss",
    "improve",
    288,
    "回复来了图标亮一个蓝点，打开对话就消失。",
    [["2027-01-02", "有数字时只显示数字，蓝点和数字不同时出现"]],
  ),
  card(
    work,
    57,
    "2027-01-02",
    "medium",
    "会话详情加上任务卡",
    "VibeBoss",
    "feature",
    287,
    "会话详情里能直接看到这件事的任务卡和步骤，点开是原来的任务详情。",
    [
      ["2027-01-01", "位置放在分工和服务器之间"],
      ["2027-01-02", "收尾任务卡时，会话一起收尾"],
    ],
  ),
  card(
    home,
    55,
    "2027-01-02",
    "small",
    "粘贴图片后光标不再跳走",
    "EchoInk",
    "bug",
    412,
    "粘贴图片后光标停在图片后面，能接着打字。",
  ),
  card(
    work,
    51,
    "2027-01-01",
    "large",
    "右侧面板定稿",
    "VibeBoss",
    "feature",
    280,
    "右侧留任务列表、想法和统计三个标签。",
    [
      ["2027-01-01", "今日要跟进先拿掉，统计单独一个标签"],
      ["2027-01-01", "已完成那一栏不放绿色标签"],
      ["2027-01-01", "筛选和切换电脑放在同一排", [["2026-12-30", "切换电脑放在标题右边"]]],
      [
        "2026-12-31",
        "去掉看板，太复杂",
        [
          ["2026-12-30", "看板按状态分四列"],
          ["2026-12-30", "看板里能拖动换状态"],
        ],
      ],
      ["2026-12-31", "刚做完的先留在进行中，再自动挪到已完成"],
      ["2026-12-31", "想法单独一个标签"],
      ["2026-12-31", "大小用三盏小灯：大红、中黄、小绿"],
      ["2026-12-31", "点卡片就展开，再点收起，不弹窗"],
      ["2026-12-30", "每张卡都能打开会话和任务详情"],
      ["2026-12-30", "项目名单独占一行"],
      ["2026-12-30", "Demo 面板最多 10 格，最少 3 格"],
      ["2026-12-29", "成员按树形排在主控下面"],
    ],
  ),
  card(
    home,
    50,
    "2027-01-01",
    "medium",
    "EchoInk 1.4.2 发版",
    "EchoInk",
    "feature",
    null,
    "已发布，使用说明书同步更新。",
    [["2027-01-01", "攒几个改动再一起发，不单独为一个小修发版"]],
  ),
  card(
    home,
    48,
    "2027-01-01",
    "small",
    "元旦通知的中英文各弹各的",
    "VibeBoss",
    "improve",
    257,
    "中文用户看中文通知，英文用户看英文通知。",
  ),
  card(
    work,
    44,
    "2026-12-31",
    "medium",
    "任务卡的规矩",
    "VibeBoss",
    "feature",
    274,
    "主控做完一步自己打勾写备注，不用另外发消息。",
    [
      ["2026-12-30", "主控自己动手做的也要打勾"],
      ["2026-12-31", "没登记过的任务不打扰我"],
    ],
  ),
  card(
    work,
    41,
    "2026-12-29",
    "small",
    "你的 PR 不再等检查",
    "VibeBoss",
    "doc",
    null,
    "本地测过就直接合，所有项目都照它。",
    [["2026-12-29", "EchoInk 给官方审核用的检查保留"]],
  ),
  card(
    home,
    39,
    "2026-12-29",
    "large",
    "两台电脑自动同步",
    "VibeBoss",
    "feature",
    223,
    "记忆、规则和技能自动同步，断开重连也不卡。",
    [["2026-12-29", "同一份技能两边都改过，整份取较新的"]],
  ),
  card(
    work,
    36,
    "2026-12-26",
    "medium",
    "介绍视频第二期",
    "video-lab",
    "feature",
    null,
    "成片、三个比例的封面和发布文案都已出。",
    [["2026-12-25", "片头改成先放结果，再讲怎么做"]],
  ),
  card(
    home,
    33,
    "2026-12-24",
    "small",
    "官网使用说明书加搜索",
    "echoink-web",
    "feature",
    96,
    "说明书左上角能搜标题和正文。",
  ),
  card(
    home,
    21,
    "2026-11-29",
    "medium",
    "笔记导出成 Word",
    "EchoInk",
    "feature",
    388,
    "标题、表格和图片都能带进 Word。",
    [["2026-11-28", "公式先导出成图片"]],
  ),
  card(
    work,
    17,
    "2026-11-26",
    "small",
    "侧栏在窄屏被切",
    "VibeBoss",
    "bug",
    141,
    "手机宽度下侧栏能完整滑出。",
  ),
];

const THREADS: Readonly<Record<string, readonly (readonly [day: string, title: string])[]>> = {
  VibeBoss: [
    ["12-23", "侧栏支持切换电脑"],
    ["12-22", "Demo 面板自动打开"],
    ["12-20", "程小帮接入"],
    ["12-18", "图片生成器"],
    ["12-16", "今天页少花额度"],
    ["12-15", "手机访问掉线"],
    ["12-12", "灵动岛在全屏时不收起"],
    ["12-09", "技能页收进设置"],
    ["12-05", "浏览器连续标注"],
    ["12-02", "会话时间筛选固定"],
    ["11-28", "文件预览加标注"],
    ["11-24", "侧栏显示项目图标"],
    ["11-19", "Windows 安装包"],
    ["11-12", "自定义应用图标"],
  ],
  EchoInk: [
    ["12-21", "选中文字后弹出工具条"],
    ["12-17", "录音转文字"],
    ["12-11", "笔记库很大时打开慢"],
    ["12-03", "深色主题配色"],
    ["11-25", "官方审核意见逐条修改"],
    ["11-18", "手写笔延迟"],
    ["11-09", "插件首版发布"],
  ],
  "video-lab": [
    ["12-19", "DeepSeek-dsh 宣传片"],
    ["12-14", "介绍视频第一期"],
    ["12-06", "字幕样式统一"],
    ["11-22", "片头动画"],
  ],
  "echoink-web": [
    ["12-13", "价格页"],
    ["12-01", "更新日志"],
    ["11-15", "官网首页改版"],
  ],
};
/** Beyond the design, for a second page. */
const threadsOf = (name: string, long = false) => [
  ...THREADS[name]!,
  ...(long && name === "VibeBoss"
    ? Array.from({ length: 12 }, (_, index) => ["11-10", `更早的会话 ${index + 1}`] as const)
    : []),
];
/** Threads take turns, so a project on both computers shows that they are put in order. */
const onMachine = (environmentId: EnvironmentId, name: string, long?: boolean) =>
  threadsOf(name, long).filter((_, index) => MACHINES[index % 2]!.id === environmentId);

const say = (title: string) => void toastManager.add({ type: "info", title });

const SampleThreads: NonNullable<TaskArchive["earlier"]>["Threads"] = (props) =>
  props.children({
    threads: threadsOf(props.project.title, props.project.count > EARLIER_PAGE)
      .slice(0, props.pages * EARLIER_PAGE)
      .map(([day, title], index) => ({
        environmentId: MACHINES[index % 2]!.id,
        threadId: ThreadId.make(`${props.project.title}-${index}`),
        title,
        createdAt: iso(`2026-${day}`),
      })),
    status: "ready",
    retry: () => {},
  });

export interface SampleArchive {
  readonly shown?: string;
  readonly empty?: boolean;
  readonly long?: boolean;
  /** The home computer is away and never answered. */
  readonly away?: boolean;
  readonly status?: TaskArchive["status"];
}

const WORKING: ReadonlyArray<TaskCardEntry> = CARDS.slice(0, 1).map((one) => {
  const id = TaskCardId.make("working");
  return {
    ...one,
    key: taskCardKey(one.environmentId, id),
    card: { ...one.card, id, title: "补上列表为空时的提示", status: "running", finishedAt: null },
  };
});

export function useSampleArchive(sample: SampleArchive): TaskArchive {
  const [shown, setShown] = useState(sample.shown ?? "2027-01");
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const all = sample.empty
    ? []
    : CARDS.filter(({ environmentId }) => !sample.away || environmentId === work.id);
  const monthOf = ({ card: { finishedAt } }: TaskCardEntry) =>
    new Date(Date.parse(finishedAt!) + UTC_OFFSET * 60_000).toISOString().slice(0, 7);
  const missing = sample.away ? [{ label: home.label, online: false }] : [];
  return {
    status: sample.status ?? "ready",
    retry: () => say("retry"),
    months: mergeFinishedMonths([
      { months: all.map((one) => ({ month: monthOf(one), count: 1 })) },
      { months: sample.empty ? [] : [{ month: "2027-01", count: WORKING.length }] },
    ]),
    shown,
    onShow: setShown,
    working: shown === "2027-01" && !sample.empty ? WORKING : [],
    cards: all
      .filter((one) => monthOf(one) === shown)
      .sort((a, b) => b.card.finishedAt!.localeCompare(a.card.finishedAt!)),
    utcOffsetMinutes: UTC_OFFSET,
    details: new Map(CARDS.map((entry) => [entry.key, entry.card])),
    open,
    onOpenChange: (key, next) =>
      setOpen(new Set(next ? [...open, key] : [...open].filter((one) => one !== key))),
    missing,
    earlier: {
      before: iso("2026-12-24"),
      projects: sample.empty
        ? []
        : mergeEarlierProjects(
            MACHINES.filter(({ id }) => !sample.away || id === work.id).map(({ id }) => ({
              environmentId: id,
              projects: Object.keys(THREADS).map((title) => ({
                projectId: ProjectId.make(title),
                title,
                count: onMachine(id, title, sample.long).length,
              })),
            })),
            ({ projectId }) => ({ key: projectId, title: projectId }),
          ),
      missing,
      projectIcon: ({ title }, className) => <Tile name={title} className={className} />,
      openThread: (environmentId, threadId) => say(`openThread ${environmentId} ${threadId}`),
      Threads: SampleThreads,
    },
  };
}

/** Everything the rows need from the app. Clicks say what they would do. */
export const SAMPLE_TASK_SOURCE: TaskCardSource = {
  entries: [],
  questions: [],
  status: "ready",
  retry: () => {},
  machines: [],
  details: new Map(),
  machine: (environmentId) => {
    const { label, machine } = MACHINES.find(({ id }) => id === environmentId) ?? home;
    return { label, kind: machine, online: true };
  },
  projectIcon: ({ card: { projectTitle } }, className) => (
    <Tile name={projectTitle} className={className} />
  ),
  projectsOf: () => [],
  Statistics: () => null,
  onIdeaStarted: () => {},
  agentIcon: () => null,
  modelName: () => "Opus 5.6",
  formatWhen: (when) => when.slice(11, 16),
  may: () => true,
  isHere: () => false,
  writeToLead: () => false,
  openThread: ({ environmentId }, id) => say(`openThread ${environmentId} ${id}`),
  openPullRequest: (_entry, { number }) => say(`openPullRequest #${number}`),
  openView: () => {},
  send: async () => null,
  settleAll: async () => null,
  answerQuestion: async () => {},
  markRead: () => {},
};

export const archivedEntries = {
  entries: CARDS,
  details: new Map(CARDS.map((one) => [one.key, one.card])),
};
