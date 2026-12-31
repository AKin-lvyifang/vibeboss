import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { MessageId, ProjectId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import {
  OrchestrationV2TurnItem,
  type OrchestrationV2Run,
  OrchestrationV2Subagent,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { superAgentThreadId } from "@t3tools/contracts/vibebossSuperAgent";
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
    /** Who it sent work to, as the card at the top right lists them. */
    readonly team?: ReadonlyArray<readonly [name: string, title: string, status: Helper["status"]]>;
  };
  readonly draft?: string;
  readonly toolsMissing?: boolean;
  readonly handover?: "preparing" | "failed";
  readonly running?: boolean;
  /** The Super Agent moves away while the user sends something. */
  readonly moving?: boolean;
}

type Said =
  | { readonly you: string; readonly id?: string; readonly by?: "agent"; readonly yesterday?: true }
  | { readonly it: string; readonly streaming?: true }
  | { readonly did: Body; readonly recordId?: string }
  | { readonly ran: string };

/** The projects of the sample cards, so their icons show. */
export const PROJECTS = ["VibeBoss", "EchoInk", "Tripplanner"].map((title) => ({
  id: ProjectId.make(`project-${title}`),
  title,
}));
const projectOf = (title: string) => PROJECTS.find((each) => each.title === title)?.id ?? null;

const place = (key: Key, over: Partial<TaskCard> = {}): PlacedCard => {
  const [sample] = sampleCards({ now: "", cards: [key] });
  if (sample === undefined) throw new Error(`No sample card ${key}`);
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
      statusLine: null,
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
      said: [{ you: "两块屏各展开 3 次，次次都要和设计稿对得上。" }],
    },
  };
};

export const CHAT_STATES: Readonly<Record<string, ChatState>> = {
  hd_closed: {
    cards: [isl, trip],
    said: [{ you: "早" }, { it: "昨晚做完两件，有一件等你确认。" }],
  },
  hd_open: { cards: [isl, trip], said: [{ you: "早" }], panel: true },
  hd_off: { cards: [isl], said: [{ you: "早" }], offline: true },
  hd_failed: { cards: [isl], said: [{ you: "早" }], offline: true, handover: "failed" },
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
  draft: drafts(draft("isl")),
  draft_long: drafts(draft("skill", { asksAt: ["plan", "pick", "merge"] })),
  draft_two: drafts(draft("web1"), draft("web2")),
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
    said: [cards(web1, web2), { you: "派出去吧" }, cards(web1), cards(web2)],
  },
  folded: {
    cards: [place("k1")],
    said: [cards(place("k1")), { it: "中间说了一句" }, cards(place("k1"))],
  },
  on_flat: one("k1"),
  on_none: one("k1", { steps: [], stepsTotal: 0, stepMarks: [] }),
  on_phase: one("k113"),
  back: one("k12"),
  resolving: one("k13"),
  merging: one("k14"),
  ask_merge: one("k15"),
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
  later: one("k121"),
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
  choose: choose(null),
  choose_got: choose(trip.card.id),
  choose_new: choose("new"),
  many: {
    cards: [skill, trip, web1, web2],
    said: [
      { you: "都给我列一下" },
      { did: { kind: "confirmMany", cards: [skill, trip, web1, web2].map(ref) } },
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
  ses_phase: lead("k113", [{ you: "#17 灵动岛", id: "card:k1:1" }]),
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
  role_wait: member("running", "两块屏各展开 3 次", { status: "approve" }),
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
function forward(state: "sent" | "withdrawn" | "undelivered"): ChatState {
  return {
    cards: [isl, trip, web2],
    said: [
      { you: "外接屏收起也要看" },
      { did: { kind: "forward", card: ref(isl), text: "外接屏收起也要看", state } },
    ],
  };
}
function choose(picked: string | null): ChatState {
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
        { you: "导航栏在窄窗口会盖住标题，修一下" },
        { it: "先看是哪个宽度开始盖住的。" },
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
            creationSource: entry.by === "agent" ? "mcp" : "web",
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
                  body: entry.did,
                },
              }
            : { ...base, type: "command_execution", input: entry.ran, output: "", exitCode: 0 };
    return decodeItem(item);
  });
  const last = runs.at(-1);
  if (running && last) runs[runs.length - 1] = { ...last, status: "running", completedAt: null };
  return { id: threadId, title, modelSelection: MODEL as never, runs, items, ...rest };
}

export const superAgentThread = (state: ChatState) =>
  chatThread(superAgentThreadId, "Super Agent", state.said ?? [], { running: state.running });
