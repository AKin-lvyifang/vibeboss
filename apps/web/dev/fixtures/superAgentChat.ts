import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { MessageId, ProjectId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import {
  OrchestrationV2TurnItem,
  type OrchestrationV2Run,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2Subagent,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  NEW_SUPER_AGENT_SETUP,
  type SuperAgentSetup,
  superAgentThreadId,
} from "@t3tools/contracts/vibebossSuperAgent";
import type {
  TaskCard,
  TaskCardRecord,
  TaskCardThreadState,
} from "@t3tools/contracts/vibebossTaskCards";

import { ENVIRONMENT_ID, type FakeThread } from "../../test/fakeEnvironment";
import { ENVIRONMENTS, sampleCards } from "./taskCards";

/** Conversations for the comparison page, named after the states of the approved demo. */
export const WORK = ENVIRONMENT_ID;
export const HOME = ENVIRONMENTS.home.id;
export interface PlacedCard {
  readonly environmentId: typeof WORK;
  readonly card: TaskCard;
}
type Key = Parameters<typeof sampleCards>[0]["cards"][number];
type Body = TaskCardRecord["body"];

export interface ChatState {
  readonly cards?: ReadonlyArray<PlacedCard>;
  readonly said?: ReadonlyArray<Said>;
  readonly offline?: boolean;
  readonly panel?: boolean;
  /** Opens this card's lead, or one of its members, in place of the Super Agent. */
  readonly thread?: {
    readonly id: string;
    readonly title: string;
    readonly said: ReadonlyArray<Said>;
    readonly member?: string;
    readonly parent?: string;
    readonly choice?: TaskCardThreadState["choice"];
    /** The command its agent wants to run. */
    readonly approval?: string;
    /** Who it sent work to, as the card at the top right lists them. */
    readonly team?: ReadonlyArray<readonly [name: string, title: string, status: Helper["status"]]>;
  };
  readonly draft?: string;
  /** Where the Super Agent runs. The home computer unless it moved. */
  readonly host?: "work";
  readonly toolsMissing?: boolean;
  readonly handover?: "preparing" | "failed";
  readonly running?: boolean;
  /** The Super Agent moves away while the user sends something. */
  readonly moving?: boolean;
  /** The first visit. Left out, the user went in long ago. */
  readonly setup?: SuperAgentSetup;
}

type Said =
  | {
      readonly you: string;
      readonly id?: string;
      readonly by?: "agent" | "system";
      readonly yesterday?: true;
    }
  | { readonly it: string; readonly streaming?: true }
  | {
      readonly did: Body;
      readonly recordId?: string;
      readonly deliveryError?: TaskCardRecord["deliveryError"];
    }
  | { readonly ran: string }
  | { readonly tool: string };

/** The projects of the sample cards, so their icons show. */
export const PROJECTS = ["VibeBoss", "EchoInk", "Tripplanner"].map((title) => ({
  id: ProjectId.make(`project-${title}`),
  title,
}));
const projectOf = (title: string) => PROJECTS.find((each) => each.title === title)?.id ?? null;

/** Ids of handed in drafts are uuids, and so are the options that pick one. */
export const versionIdOf = (number: number) =>
  `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
function withVersions(card: TaskCard): TaskCard {
  const versions = card.ask?.demoVersions;
  if (!card.ask || !versions) return card;
  const idOf = (id: string) =>
    versions.some(({ versionId }) => versionId === id) ? versionIdOf(Number(id)) : id;
  return {
    ...card,
    ask: {
      ...card.ask,
      options: card.ask.options.map((option) => ({ ...option, id: idOf(option.id) })),
      demoVersions: versions.map((version) => ({
        ...version,
        threadId: card.leadThreadId ?? version.threadId,
        versionId: idOf(version.versionId),
      })),
    },
  };
}
/** The same steps before anyone started, as a card shows them right after it was sent out. */
export function justSent(id: string): Partial<TaskCard> {
  const [sample] = sampleCards({ now: "", cards: [id as Key] });
  if (sample === undefined) return {};
  const { steps, stepsTotal, leadThreadId, lead } = sample.card;
  return {
    stepsDone: 0,
    stepsTotal,
    leadThreadId,
    lead,
    statusLine: null,
    steps: steps.map((step, index) => ({
      ...step,
      state: index === 0 ? "doing" : "todo",
      ...(step.children && {
        children: step.children.map((child) => ({ ...child, state: "todo" as const })),
      }),
    })),
    stepMarks: Array.from({ length: stepsTotal }, (_, index) => (index === 0 ? "doing" : "todo")),
  } as Partial<TaskCard>;
}

const place = (key: Key, over: Partial<TaskCard> = {}): PlacedCard => {
  const [found] = sampleCards({ now: "", cards: [key] });
  if (found === undefined) throw new Error(`No sample card ${key}`);
  const sample = { ...found, card: withVersions(found.card) };
  return {
    environmentId: ENVIRONMENTS[sample.machine].id === HOME ? (HOME as typeof WORK) : WORK,
    card: { ...sample.card, projectId: projectOf(sample.card.projectTitle), ...over },
  };
};
/** The same card before it was sent out. */
const draft = (key: Key, over: Partial<TaskCard> = {}): PlacedCard => {
  const { environmentId, card } = place(key);
  return {
    environmentId,
    card: {
      ...card,
      status: "draft",
      // The server repeats the description here.
      statusLine: card.description,
      settledAt: null,
      finishedAt: null,
      activity: undefined,
      ask: null,
      roles: [],
      working: [],
      stepsDone: 0,
      stepsTotal: 0,
      stepMarks: [],
      steps: [],
      lead: null,
      leadThreadId: null,
      startedAt: null,
      report: null,
      pullRequest: null,
      pullRequests: [],
      pullRequestCount: 0,
      qa: null,
      ...over,
    } as TaskCard,
  };
};
const ref = ({ environmentId, card }: PlacedCard) => ({
  environmentId,
  id: card.id,
  number: card.number,
  title: card.title,
  kind: card.kind,
  size: card.size,
});
const cards = (...placed: ReadonlyArray<PlacedCard>): Said => ({
  did: {
    kind: "cards",
    cards: placed.map(ref),
    ...(placed[0] && { planVersion: placed[0].card.planVersion }),
  },
});
const one = (key: Key, over?: Partial<TaskCard>): ChatState => {
  const placed = place(key, over);
  return { cards: [placed], said: [cards(placed)] };
};
const drafts = (...placed: ReadonlyArray<PlacedCard>): ChatState => ({
  cards: placed,
  said: [cards(...placed)],
});

const isl = place("isl");
const trip = place("trip");
const web1 = place("web1");
const web2 = place("web2");
const skill = place("skill");
const cut = place("cut");
const k1 = place("k1");
const pick3 = place("k16").card;
const STOP_OR_RETRY: Options = [
  { id: "stop", role: "secondary" },
  { id: "retry", role: "primary" },
];
type Options = NonNullable<TaskCard["ask"]>["options"];
/** Something went wrong, in the words of the server's own question. */
const failed = (cause: NonNullable<TaskCard["ask"]>["cause"], options: Options): ChatState =>
  one("k18", {
    status: cause?.kind === "quota" ? "confirm" : "error",
    ask: { ...place("k18").card.ask!, question: null, cause: cause!, options },
  });
/** Its lead works on the computer the conversations open on. */
const here = <State extends ChatState>(state: State): State => ({
  ...state,
  cards: state.cards?.map((placed) => ({ ...placed, environmentId: WORK })),
});
const at = (minute: number) =>
  DateTime.makeUnsafe(Date.parse("2026-12-23T01:00:00.000Z") + minute * 60_000);

const LEAD_SAID: ReadonlyArray<Said> = [
  { you: "#17 灵动岛在外接屏上展开变形", id: "card:k1:1" },
  {
    did: { kind: "steps", card: ref(place("k1")), written: 4, finished: [], removed: 0, added: 0 },
  },
];
const lead = (key: Key, said: ReadonlyArray<Said> = LEAD_SAID, over?: Partial<TaskCard>) => {
  const placed = place(key, over);
  return {
    cards: [placed],
    said: [cards(placed)],
    thread: { id: `${placed.card.id}-lead`, title: placed.card.title, said },
  } satisfies ChatState;
};
const member = (
  state: TaskCard["roles"][number]["state"],
  brief: string,
  over: Partial<TaskCard> = {},
): ChatState => {
  const { card } = place("k1");
  const roles = card.roles.map((role, index) => (index === 1 ? { ...role, state, brief } : role));
  const placed = place("k1", { roles, ...over });
  return {
    cards: [placed],
    said: [],
    thread: {
      id: "k1-1",
      title: "@QA：验收 · 灵动岛外接屏",
      member: "QA",
      parent: "k1-lead",
      said: [
        {
          you: "任务：灵动岛在外接屏上展开变形。你负责：按任务卡验一遍，写清通过没通过、哪些没验。只做这一件，做完把结果交回来。",
        },
        ...(state === "done" || state === "failed" ? [{ it: brief }] : []),
      ],
    },
  };
};

const READ: SuperAgentSetup["finished"] = [
  { step: "personal", count: 14 },
  { step: "rules", count: 9 },
  { step: "lessons", count: 23 },
  { step: "projects", count: 5 },
  { step: "saving" },
];
const NOTES: SuperAgentSetup["notes"] = [
  { chapter: "about", text: "产品经理，没有开发经验", source: { kind: "personal" } },
  { chapter: "about", text: "用中文，先说结论，分点写", source: { kind: "personal" } },
  {
    chapter: "manner",
    text: "合并和发版先问你，改字和小样式直接做",
    source: { kind: "rules" },
  },
  { chapter: "manner", text: "修 Bug 要附修好前后的记录", source: { kind: "rules" } },
  { chapter: "manner", text: "界面稿由你本人定，不替你选", source: { kind: "lessons" } },
  {
    chapter: "story",
    text: "VibeBoss 的手机推送已修好，正在真机验收",
    source: { kind: "project", title: "VibeBoss" },
  },
  {
    chapter: "story",
    text: "EchoInk 攒几个改动再一起发版",
    source: { kind: "project", title: "EchoInk" },
  },
  {
    chapter: "story",
    text: "Tripplanner 的预订管理一期在评审",
    source: { kind: "project", title: "Tripplanner" },
  },
];
/** The first memory with this many steps done, with the notes the approved demo has by then. */
export const setupAfter = (steps: number): SuperAgentSetup => ({
  phase: steps === READ.length ? "done" : "running",
  entered: false,
  finished: READ.slice(0, steps),
  notes: NOTES.slice(0, steps >= 5 ? 8 : steps >= 3 ? 5 : steps >= 1 ? 2 : 0),
});
const tonight = new Date();
tonight.setHours(21, 0, 0, 0);
const visit = (setup: SuperAgentSetup): ChatState => ({ cards: [], said: [], setup });

export const CHAT_STATES: Readonly<Record<string, ChatState>> = {
  welcome_new: visit(NEW_SUPER_AGENT_SETUP),
  welcome_running: visit(setupAfter(3)),
  welcome_failed: visit({
    ...setupAfter(4),
    phase: "failed",
    failure: { reason: "quota", provider: "Claude", resetsAt: tonight.toISOString() },
  }),
  welcome_empty: visit({
    ...setupAfter(5),
    finished: READ.map(({ step, count }) => (count === undefined ? { step } : { step, count: 0 })),
    notes: [],
  }),
  welcome_done: visit(setupAfter(5)),
  welcome_in: { ...visit({ ...setupAfter(5), entered: true }), panel: innerWidth >= 768 },
  hd_closed: {
    cards: [isl, trip],
    said: [{ you: "早" }, { it: "昨晚做完两件，有一件等你确认。" }],
  },
  hd_open: { cards: [isl, trip], said: [{ you: "早" }], panel: true },
  hd_off: { cards: [isl], said: [{ you: "早" }], offline: true },
  hd_failed: { cards: [isl], said: [{ you: "早" }], handover: "failed" },
  tools_missing: { cards: [isl], said: [{ you: "早" }], toolsMissing: true },
  empty: { cards: [], said: [] },
  talk: {
    cards: [trip, isl],
    said: [
      { you: "我的行程首页出两版，明天要", yesterday: true },
      { ran: "读取全局记忆" },
      { ran: "新建任务，派给 Tripplanner 项目主控" },
      { it: "已派给 Tripplanner。设计会用两家智能体各出一版，互不参考，完成后一起给你选。" },
      cards(trip),
      { you: "有人说手机上贴不了图，查一下" },
      { ran: "新建任务，派给 VibeBoss 项目主控" },
      { it: "已派给 VibeBoss 去查。修好以后停在发版前，由你决定什么时候发。" },
      cards(isl),
    ],
  },
  busy: { cards: [], said: [{ you: "灵动岛那件怎么样了" }], moving: true },
  thinking: { cards: [], said: [{ you: "灵动岛那件怎么样了" }], running: true },
  moved: {
    host: "work",
    cards: [isl],
    said: [{ you: "早" }, { did: { kind: "hostMoved", from: "主电脑", to: "公司电脑" } }],
  },
  cite: {
    cards: [],
    said: [
      { you: "灵动岛修好以后要发版吗" },
      {
        it: "先合并，不发版。你说过[合并和发版分开确认](memory:m1)，也说过[攒几个改动再一起发](memory:m2)，[早先的说法](memory:lost)已经不算。\n\n1. 列表里也有[一处](memory:m2)\n2. 第二条",
      },
    ],
  },
  rich: {
    cards: [],
    said: [
      { you: "角色怎么分" },
      {
        it: "现在有四个角色：\n\n| 角色 | 用谁 | 做什么 |\n| --- | --- | --- |\n| frontend | Claude | 写页面 |\n| backend | Codex | 写后端 |\n\n1. 先看**分工**\n2. 再看 `额度`\n\n- 要改就直接说",
      },
    ],
  },
  draft: drafts(draft("isl", { asksAt: ["merge"] })),
  draft_bare: drafts(draft("isl", { asksAt: ["plan", "merge"] })),
  draft_long: drafts(draft("skill", { asksAt: ["plan", "pick", "merge"] })),
  draft_two: drafts(draft("web1"), draft("web2")),
  // Still reachable once the home computer, which has the first one, goes offline.
  draft_two_work: { ...drafts(draft("web1"), draft("web2")), host: "work" },
  draft_v2: (() => {
    const now = draft("skill", { planVersion: 2, asksAt: ["plan", "pick", "merge"] });
    return {
      cards: [now],
      said: [
        { did: { kind: "cards", cards: [ref(now)], planVersion: 1 } },
        { you: "最近用过的先不做" },
        { did: { kind: "cards", cards: [ref(now)], planVersion: 2 } },
      ],
    } satisfies ChatState;
  })(),
  sent: {
    cards: [web1, web2],
    said: [
      cards(web1, web2),
      { you: "派出去吧" },
      { did: { kind: "cards", cards: [web1, web2].map(ref), sent: "reply" } },
    ],
  },
  folded: {
    cards: [place("k1")],
    said: [cards(place("k1")), { it: "中间说了一句" }, cards(place("k1"))],
  },
  on_flat: one("k1"),
  on_none: one("k114"),
  on_phase: one("k113"),
  on_wait: one("k114", { working: [], roles: [] }),
  on_night: one("k114", { working: [], roles: [], autoStarted: true }),
  provisional: here(lead("k114", [LEAD_SAID[0]!], { provisional: true })),
  back: one("k12"),
  resolving: one("k13"),
  merging: one("k14", { working: [] }),
  ask_merge: one("k15"),
  ask_ship: one("web2"),
  ask_two: drafts(place("skill2"), place("pop2")),
  step_ask: one("trip2", {
    ask: {
      id: "ask-step",
      gate: "question",
      question: "「出 A、B 两版首页」已完成，是否继续？",
      detail: "两版都能点，用的同一份行程",
      options: [
        { id: "rework", label: "返工", role: "secondary" },
        { id: "go", label: "继续", role: "primary" },
      ],
      askedAt: "2026-12-23T01:08:00.000Z",
    },
  }),
  pick3: one("k16"),
  approve: one("k17"),
  error: one("k18"),
  error_draft: one("k19"),
  conflict: one("k110"),
  solved: one("k111"),
  check: one("k131"),
  done: one("k123"),
  queue: one("k132"),
  stopped: one("k118"),
  hold: one("k119"),
  later: one("k120"),
  no_quota: one("k121"),
  web_hold: one("web2", {
    status: "waiting",
    ask: null,
    waiting: { reason: "hold", note: "你说先不上线", autoStart: false, gate: "ship" },
  }),
  dropped: one("k118", { status: "dropped", statusLine: "不做了，和另一件重复", waiting: null }),
  long: one("k114", { description: Array(6).fill(k1.card.description).join("") }),
  draft_none: drafts(draft("isl", { asksAt: [] })),
  // What the design left out.
  quota: failed({ kind: "quota", who: "Claude" }, [
    { id: "codex", label: "Codex", role: "secondary" },
    { id: "antigravity", label: "Antigravity", role: "secondary" },
  ]),
  merge_failed: failed({ kind: "mergeFailed" }, STOP_OR_RETRY),
  ship_failed: failed({ kind: "shipFailed" }, STOP_OR_RETRY),
  pick1: one("k16", {
    ask: {
      ...pick3.ask!,
      options: [pick3.ask!.options[0]!, pick3.ask!.options[1]!],
      demoVersions: pick3.ask!.demoVersions!.slice(0, 1),
    },
  }),
  pick6: one("k16", {
    ask: {
      ...pick3.ask!,
      options: [
        pick3.ask!.options[0]!,
        ...[1, 2, 3, 4, 5, 6].map((each) => ({
          id: `${each}`,
          label: `第 ${each} 稿`,
          role: "secondary" as const,
        })),
      ],
    },
  }),
  finding: { cards: [isl], said: [{ you: "早" }], offline: true, draft: "灵动岛那件怎么样了" },
  list: {
    cards: [skill, trip, web1, web2],
    said: [
      { you: "都给我列一下" },
      {
        it: "有四件在等你：\n\n1. 技能页重做：三稿都出好了，建议第 2 稿\n2. 行程首页：建议 B\n3. 关于页的下载链接：等你批准上线\n4. 页脚入口：可以上线\n\n可以按编号一句话回复，也可以在右侧逐件点。",
      },
    ],
  },
  log_ship: one("k11"),
  log_design: one("k130"),
  off_run: { ...one("k133"), offline: true },
  off_ask: { ...one("k117"), offline: true },
  long_title: one("k15", {
    title: "更新日志页支持按版本号和日期查找，并且能从手机上直接分享给别人看一眼",
  }),
  unloaded: { cards: [], said: [cards(place("k1"))] },
  gone: { cards: [], said: [cards(place("cut"))], offline: true },
  idea: { cards: [cut], said: [{ it: "先放进「想法」。" }, cards(cut)] },
  withdrawn: (() => {
    const back = place("cut", {
      title: isl.card.title,
      projectTitle: isl.card.projectTitle,
      startedAt: "2026-12-23T01:00:00.000Z",
    });
    return { cards: [back], said: [cards(back)] } satisfies ChatState;
  })(),
  fwd: forward("sent"),
  fwd_off: forward("withdrawn"),
  fwd_lost: forward("undelivered"),
  fwd_not_back: forward("sent", "withdraw"),
  choose: choose(null),
  choose_lost: choose(null, "choose"),
  choose_got: choose(trip.card.id),
  choose_new: choose("new"),
  many: {
    cards: [skill, trip, web1, web2],
    said: [
      { you: "都给我列一下" },
      { did: { kind: "confirmMany", cards: [skill, trip, web1, web2].map(ref) } },
    ],
  },
  told: {
    cards: [],
    said: [
      { you: "早" },
      { it: "早。" },
      { you: "任务有变化：#4 等用户确认", by: "system" },
      { tool: "userMessage" },
      { ran: "读取任务" },
      { it: "灵动岛那件要你定一下合并。" },
    ],
  },
  mem: memory(false),
  mem_off: memory(true),
  answered: {
    cards: [isl],
    said: [
      {
        did: {
          kind: "answered",
          card: ref(isl),
          question: "两块屏都要验吗？",
          answer: "都要，各 3 次",
        },
      },
    ],
  },
  in_text: { cards: [], said: [{ you: "早" }], draft: "灵动岛那件怎么样了" },
  in_empty: { cards: [], said: [{ you: "早" }] },
  in_long: { cards: [], said: [{ you: "早" }], draft: Array(12).fill("一行字").join("\n") },
  ses_run: lead("k1"),
  ses_phase: here(lead("k113", [LEAD_SAID[0]!])),
  ses_ask: lead("k15"),
  ses_approve: lead("k17"),
  ses_conflict: lead("k110"),
  ses_solved: lead("k111"),
  ses_error: lead("k18"),
  ses_check: lead("k131"),
  ses_done: lead("k123"),
  ses_wait: lead("k119"),
  ses_log: lead("k15", [
    ...LEAD_SAID,
    {
      did: {
        kind: "steps",
        card: ref(place("k1")),
        finished: [
          { label: "1", title: "复现并修好", note: "改了 1 个文件，附修前修后两份记录" },
          { label: "2", title: "两块屏展开各验 3 次", note: "通过，次次都对得上" },
        ],
        removed: 0,
        added: 0,
      },
    },
    { you: "外接屏收起也要看", id: "forward:f1" },
    { it: "收到，加进这件任务。" },
    { you: "#17 两块屏都要，各 3 次", id: "answer:a1", by: "agent" },
    { you: "#17 返工：收起时还差一点", id: "rework:r1" },
    { you: "刚才那句作废：外接屏收起也要看", id: "withdraw:w1" },
  ]),
  ses_change: changed(),
  team_off: team([
    ["backend", "第 1 稿", "running"],
    ["gpt-designer", "第 2 稿", "running"],
  ]),
  team: team([
    ["backend", "第 1 稿", "running"],
    ["gpt-designer", "第 2 稿", "running"],
    ["QA", "验收", "completed"],
  ]),
  team_stop: team([
    ["backend", "第 1 稿", "completed"],
    ["backend", "第 2 稿", "cancelled"],
    ["QA", "验收", "cancelled"],
  ]),
  team_fail: team([
    ["backend", "第 1 稿", "completed"],
    ["QA", "验收", "failed"],
  ]),
  bar: want("nav", "carded"),
  made: want("nav", "carded"),
  make_ask: want("nav", "asking"),
  make_no: want("nav", "declined"),
  role_run: member("running", "两块屏各展开 3 次"),
  role_done: member("done", "通过，次次都对得上"),
  role_stop: member("stopped", "已停下，做法改了"),
  role_wait: (() => {
    const state = member("running", "两块屏各展开 3 次", { status: "approve" });
    return { ...state, thread: { ...state.thread!, approval: "pnpm run deploy --prod" } };
  })(),
  role_fail: member("failed", "没通过：外接屏收起后还差一点"),
};

function team(sent: NonNullable<NonNullable<ChatState["thread"]>["team"]>): ChatState {
  const state = lead("k1");
  return { ...state, thread: { ...state.thread, team: sent } };
}
/** The way of doing it changed half way: one step was dropped and another added. */
function changed(): ChatState {
  const { steps } = place("k1").card;
  const over: Partial<TaskCard> = {
    status: "running",
    ask: null,
    stepsDone: 1,
    stepsTotal: 4,
    stepMarks: ["done", "doing", "todo", "todo"],
    steps: [
      { ...steps[0]!, state: "done", note: "改了 1 个文件，附修前修后两份记录" },
      { ...steps[1]!, state: "cut", cutReason: "做法改了" },
      { ...steps[1]!, id: "s5", title: "只验内建屏", state: "doing" },
      { ...steps[2]!, state: "todo" },
      { ...steps[3]!, state: "todo", ask: true },
    ],
    changes: [
      {
        at: "2026-12-23T09:30:00+08:00",
        quote: "先别管外接屏",
        removed: ["两块屏展开各验 3 次"],
        added: ["只验内建屏"],
      },
    ],
  };
  return lead(
    "k1",
    [
      LEAD_SAID[0]!,
      { did: { kind: "steps", card: ref(place("k1")), finished: [], removed: 1, added: 1 } },
    ],
    over,
  );
}
type DeliveryError = TaskCardRecord["deliveryError"];
function forward(
  state: "sent" | "withdrawn" | "undelivered",
  deliveryError?: DeliveryError,
): ChatState {
  return {
    cards: [isl, trip, web2],
    said: [
      { you: "外接屏收起也要看" },
      {
        did: { kind: "forward", card: ref(isl), text: "外接屏收起也要看", state },
        ...(deliveryError && { deliveryError }),
      },
    ],
  };
}
function choose(picked: string | null, deliveryError?: DeliveryError): ChatState {
  const said: Said[] = [
    { you: "标题字号加大" },
    {
      did: {
        kind: "choose",
        question: "这句是说哪一件？",
        cards: [trip, isl].map(ref),
        allowNew: true,
        picked: picked as never,
      },
      ...(deliveryError && { deliveryError }),
    },
  ];
  if (picked === trip.card.id) {
    said.push({ did: { kind: "forward", card: ref(trip), text: "标题字号加大", state: "sent" } });
  }
  return { cards: [trip, isl], said };
}
function memory(undone: boolean): ChatState {
  return {
    cards: [],
    said: [
      {
        did: { kind: "remembered", changeId: "c1", text: "EchoInk 攒几个改动再一起发版", undone },
      },
    ],
  };
}
function want(key: Key, state: "asking" | "declined" | "carded"): ChatState {
  const { steps } = place(key).card;
  const placed = place(key, {
    status: "running",
    pullRequest: null,
    pullRequests: [],
    finishedAt: null,
    stepsDone: 1,
    stepsTotal: 5,
    stepMarks: ["done", "doing", "todo", "todo", "todo"],
    steps: steps
      .filter(({ state }) => state !== "cut")
      .map((step, index) => ({
        ...step,
        state: index === 0 ? "done" : index === 1 ? "doing" : "todo",
      })),
  });
  const threadId = `${placed.card.id}-lead`;
  return {
    cards:
      state === "carded"
        ? [{ ...placed, card: { ...placed.card, leadThreadId: threadId as never } }]
        : [],
    said: [],
    thread: {
      id: threadId,
      title: placed.card.title,
      choice: state,
      said: [
        { you: "侧栏的更新按钮点了没反应，修一下" },
        { it: "先查清楚为什么点不到，再改。" },
        { did: { kind: "wantCard", state, ...(state === "carded" ? { card: ref(placed) } : {}) } },
      ],
    },
  };
}

const CLAUDE = ProviderInstanceId.make("claudeAgent");
export const MODEL = {
  instanceId: CLAUDE,
  model: "sonnet",
  options: [{ id: "effort", value: "low" }],
};
type Helper = OrchestrationV2ThreadProjection["subagents"][number];
const decodeHelper = Schema.decodeSync(OrchestrationV2Subagent);
export const helpers = (
  parent: string,
  sent: NonNullable<NonNullable<ChatState["thread"]>["team"]>,
): Helper[] =>
  sent.map(([name, title, status], index) =>
    decodeHelper({
      id: `helper-${index}`,
      threadId: parent,
      runId: null,
      parentNodeId: "root",
      origin: "app_owned",
      createdBy: "agent",
      driver: "claudeAgent",
      providerInstanceId: CLAUDE,
      providerThreadId: null,
      childThreadId: `${parent}-${index}`,
      nativeTaskRef: null,
      prompt: title,
      title: `@${name}：${title}`,
      model: "sonnet",
      status,
      result: null,
      startedAt: at(index),
      completedAt: status === "running" ? null : at(index + 3),
      updatedAt: at(index + 3),
    }),
  );
const decodeRequest = Schema.decodeUnknownSync(OrchestrationV2RuntimeRequest);
/** An agent of this thread stopped at a command and waits for a yes. */
export function withApproval(thread: FakeThread, command: string): FakeThread {
  const requestId = `${thread.id}-approval`;
  const run = thread.runs.at(-1)!;
  const time = at(60);
  return {
    ...thread,
    items: [
      ...thread.items,
      decodeItem({
        id: `${requestId}-item`,
        threadId: thread.id,
        runId: run.id,
        nodeId: "root",
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: thread.items.length,
        status: "waiting",
        title: null,
        startedAt: time,
        completedAt: null,
        updatedAt: time,
        type: "approval_request",
        requestId,
        requestKind: "command",
        prompt: command,
      }),
    ],
    runtimeRequests: [
      decodeRequest({
        id: requestId,
        nodeId: "root",
        providerTurnId: null,
        nativeRequestRef: null,
        kind: "command",
        status: "pending",
        responseCapability: { type: "live", providerSessionId: "session" },
        createdAt: time,
        resolvedAt: null,
      }),
    ],
  };
}
const decodeItem = Schema.decodeUnknownSync(OrchestrationV2TurnItem);

/** A thread that says exactly this. A new run starts with every message to it. */
export function chatThread(
  id: string,
  title: string,
  said: ReadonlyArray<Said>,
  more: Partial<FakeThread> & { readonly running?: boolean | undefined } = {},
): FakeThread {
  const { running, ...rest } = more;
  const threadId = ThreadId.make(id);
  const runs: OrchestrationV2Run[] = [];
  const open = (messageId: string, minute: number) =>
    runs.push({
      id: RunId.make(`${id}-run-${runs.length}`),
      threadId,
      ordinal: runs.length + 1,
      providerInstanceId: CLAUDE,
      modelSelection: MODEL as never,
      providerThreadId: null,
      userMessageId: MessageId.make(messageId),
      rootNodeId: null,
      activeAttemptId: null,
      status: "completed",
      requestedAt: at(minute),
      startedAt: at(minute),
      completedAt: at(minute + 5 / 60),
      checkpointId: null,
      contextHandoffId: null,
    });
  let minute = 0;
  const items = said.map((entry, ordinal) => {
    const itemId = ("you" in entry ? entry.id : undefined) ?? `${id}-${ordinal}`;
    if ("you" in entry || runs.length === 0) {
      minute = ordinal * 2 - ("yesterday" in entry ? 24 * 60 : 0);
      open(itemId, minute);
    }
    // Everything a message set off took five seconds.
    const time = at("you" in entry ? minute : minute + 5 / 60);
    const base = {
      id: TurnItemId.make(itemId),
      threadId,
      // The server adds this line on its own, outside any turn.
      runId: "did" in entry && entry.did.kind === "hostMoved" ? null : runs.at(-1)!.id,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal,
      status: "completed",
      title: null,
      startedAt: time,
      completedAt: time,
      updatedAt: time,
    };
    const item =
      "you" in entry
        ? {
            ...base,
            type: "user_message",
            messageId: MessageId.make(itemId),
            text: entry.you,
            attachments: [],
            inputIntent: "turn_start",
            createdBy: entry.by ?? "user",
            creationSource: entry.by === "agent" ? "mcp" : entry.by === "system" ? "server" : "web",
          }
        : "it" in entry
          ? {
              ...base,
              type: "assistant_message",
              messageId: MessageId.make(itemId),
              text: entry.it,
              streaming: entry.streaming === true,
            }
          : "did" in entry
            ? {
                ...base,
                type: "task_card",
                record: {
                  recordId: entry.recordId ?? itemId,
                  threadId,
                  revision: 1,
                  ...(entry.deliveryError && { deliveryError: entry.deliveryError }),
                  body: entry.did,
                },
              }
            : "tool" in entry
              ? {
                  ...base,
                  type: "dynamic_tool",
                  toolName: entry.tool,
                  input: { text: "内置提示词" },
                }
              : { ...base, type: "command_execution", input: entry.ran, output: "", exitCode: 0 };
    return decodeItem(item);
  });
  const last = runs.at(-1);
  if (running && last) runs[runs.length - 1] = { ...last, status: "running", completedAt: null };
  return { id: threadId, title, modelSelection: MODEL as never, runs, items, ...rest };
}

/** The row the server adds below the others once a button sent these drafts out. */
export function sentRow(placed: ReadonlyArray<PlacedCard>, recordId: string, ordinal: number) {
  const { items } = chatThread(superAgentThreadId, "Super Agent", [
    { you: "派出去吧" },
    { did: { kind: "cards", cards: placed.map(ref), sent: "click" }, recordId },
  ]);
  return { ...items[1]!, id: TurnItemId.make(recordId), ordinal };
}

export const superAgentThread = (state: ChatState) =>
  chatThread(superAgentThreadId, "Super Agent", state.said ?? [], { running: state.running });
