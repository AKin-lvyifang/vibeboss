import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  SuperAgentError,
  type SuperAgentChapter,
  type SuperAgentProfile,
  type SuperAgentState,
} from "@t3tools/contracts/vibebossSuperAgent";
import { TaskCardId, type TaskCardRef } from "@t3tools/contracts/vibebossTaskCards";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import type { ProfileChange } from "../src/components/vibeboss/superAgent/profile/ProfileHistoryDialog";

// The approved design's own words and numbers. Every number is made up.

const card = (id: string): TaskCardRef => ({
  environmentId: EnvironmentId.make("dev"),
  id: TaskCardId.make(id),
});

const TERMS = [
  "分电脑＝公司那台",
  "家里电脑＝主电脑",
  "WebBoss、VB＝VibeBoss",
  "小帮＝程小帮",
  "灵动岛＝VibeBoss 的桌面浮窗",
];

export const PROFILE: SuperAgentProfile = {
  revision: "1",
  level: { level: 14, points: 347, target: 436 },
  finishedCards: 126,
  knownDays: 41,
  words: [...TERMS, ...Array.from({ length: 18 }, (_, index) => `别的词 ${index + 1}`)],
  chapters: {
    manner: [
      "==我先说结论==，再说为什么。你看不懂的词我不用，非用不可就当场解释一句。",
      "拿不准你说的是哪件事，我只问一句，不瞎猜。你的想法有问题，我先说出来，再照你定的做。",
      "你说==「我去睡觉了」==，就是全交给我。我不停下来问，要你点头的先攒着，等你回来一起说。",
      "你让我转话，我先听懂再补全，不原样照搬。",
    ].map((text, index) => ({ id: `manner-${index}`, text })),
    about: [
      "你是==方哥==，产品经理，没写过代码。业余做自己的软件，也拍视频。",
      "你看东西==先看结果==，再看 1、2、3。讨厌打比方，要具体例子，能画图就别写字。",
      "你有两台电脑，一台在公司，一台在家。",
      `你常说的词：${TERMS.join("，")}`,
    ].map((text, index) => ({ id: `about-${index}`, text })),
    story: [
      {
        id: "story-0",
        text: "改到==第八版==你点头了。中间去掉了看板，你说太复杂。",
        card: { ref: card("panel"), title: "右侧面板定稿", date: "2027-01-01" },
      },
      {
        id: "story-1",
        text: "主控做完一步自己打勾写备注，不用发消息。==这个主意是你提的==。",
        card: { ref: card("rules"), title: "任务卡的规矩", date: "2026-12-31" },
      },
      {
        id: "story-2",
        text: "本地测过就直接合。这句你前后说过四次，这次写进了规则，所有项目都照它。",
        card: { ref: card("merge"), title: "你的 PR 不再等检查", date: "2026-12-29" },
      },
    ],
  },
};

/** The third chapter's passages as the design for finished tasks shows them. */
export const STORY = [
  "双机自动同步：VibeBoss 已在两台电脑实测打通同步，记忆、规则和技能不用再手动搬。",
  "项目记忆迁移：VibeBoss 完成了 6 个项目的旧记忆迁移和任务、现状整理。",
  "发版流程升级：VibeBoss 改用 GitHub 打包，首次发布成功，两台电脑均已升级并正常启动。",
  "首批插件上线：VibeBoss 的白板、Markmap 和 Marp 插件已上架，断网修复也通过了线上验证。",
  "宣传片制作：DeepSeek-dsh 宣传片已完成并通过验收。",
].map((text, index) => ({ id: `earlier-${index}`, text, group: "大事" }));

export const FIRST_OPEN: SuperAgentProfile = {
  revision: "0",
  level: { level: 1, points: 0, target: 100 },
  finishedCards: 0,
  knownDays: 1,
  words: [],
  chapters: { manner: [], about: [], story: [] },
};

export const CHANGES: ProfileChange[] = [
  {
    id: "change-2",
    chapter: "story",
    heading: "右侧面板定稿",
    before: "改到==第八版==你点头了。",
    after: "改到==第八版==你点头了。中间去掉了看板，你说太复杂。",
    at: new Date(2027, 0, 1, 1, 26).toISOString(),
    undone: false,
    undoable: true,
  },
  {
    id: "change-1",
    chapter: "about",
    heading: "About you",
    before: "你常说的词：分电脑＝公司那台，家里电脑＝主电脑，WebBoss、VB＝VibeBoss，小帮＝程小帮",
    after: `你常说的词：${TERMS.join("，")}`,
    at: new Date(2026, 11, 31, 16, 40).toISOString(),
    undone: false,
    undoable: true,
  },
  {
    id: "change-0",
    chapter: "manner",
    heading: "How I work",
    before: "你说==「我去睡觉了」==，就是全交给我。",
    after: "你说==「我去睡觉了」==，就是全交给我。我不停下来问，要你点头的先攒着，等你回来一起说。",
    at: new Date(2026, 11, 30, 22, 16).toISOString(),
    undone: false,
    undoable: true,
  },
];

export type FailureCode = SuperAgentError["code"];
export const failure = (code: FailureCode) =>
  new SuperAgentError({ code, detail: "The profile file could not be opened." });
const pause = () => new Promise((resolve) => setTimeout(resolve, 120));

/** Stands in for the server: one profile, its history, and the failures to try. */
export class SampleHost {
  profile: SuperAgentProfile;
  changes: ProfileChange[];
  live: Pick<SuperAgentState, "robot" | "robotChosen" | "level">;
  /** The next change of each kind fails with this once. */
  fail: Partial<Record<"save" | "undo" | "robot" | "history", FailureCode>> = {};
  version = 0;
  private listener: () => void = () => {};
  subscribe = (listener: () => void) => {
    this.listener = listener;
    return () => {
      this.listener = () => {};
    };
  };

  constructor(profile: SuperAgentProfile, changes: ProfileChange[]) {
    this.profile = profile;
    this.changes = changes;
    this.live = { robot: "crown", robotChosen: profile !== FIRST_OPEN, level: profile.level };
  }

  private refused(
    kind: keyof SampleHost["fail"],
  ): AtomCommandResult<never, SuperAgentError> | null {
    const code = this.fail[kind];
    if (code === undefined) return null;
    delete this.fail[kind];
    return AsyncResult.failure(Cause.fail(failure(code)));
  }

  private write(chapter: SuperAgentChapter, passageId: string, text: string) {
    this.profile = {
      ...this.profile,
      revision: String(Number(this.profile.revision) + 1),
      chapters: {
        ...this.profile.chapters,
        [chapter]: this.profile.chapters[chapter].map((passage) =>
          passage.id === passageId ? { ...passage, text } : passage,
        ),
      },
    };
  }

  push(
    next: Partial<Pick<SuperAgentState, "robot" | "robotChosen" | "level">>,
    finishedCards?: number,
  ) {
    this.live = { ...this.live, ...next };
    if (finishedCards !== undefined) {
      this.profile = { ...this.profile, level: this.live.level, finishedCards };
    }
    this.version += 1;
    this.listener();
  }

  configure = async (input: { readonly robot: SuperAgentState["robot"] }) => {
    await pause();
    const refused = this.refused("robot");
    if (refused) return refused;
    this.push({ ...input, robotChosen: true });
    return AsyncResult.success(null);
  };

  savePassage = async (input: {
    readonly chapter: SuperAgentChapter;
    readonly passageId: string;
    readonly text: string;
  }) => {
    await pause();
    const refused = this.refused("save");
    if (refused) return refused;
    const { chapter, passageId, text } = input;
    const passage = this.profile.chapters[chapter].find(({ id }) => id === passageId);
    this.changes = [
      {
        id: `${passageId}@${this.profile.revision}`,
        chapter,
        heading: passage?.card?.title ?? "",
        before: passage?.text ?? "",
        after: text,
        at: new Date().toISOString(),
        undone: false,
        undoable: true,
      },
      ...this.changes,
    ];
    this.write(chapter, passageId, text);
    return AsyncResult.success(this.profile);
  };

  undoPassage = async ({
    changeId,
  }: {
    readonly changeId: string;
  }): Promise<AtomCommandResult<SuperAgentProfile, SuperAgentError>> => {
    await pause();
    const refused = this.refused("undo");
    if (refused) return refused;
    const change = this.changes.find(({ id }) => id === changeId);
    const passage =
      change &&
      this.profile.chapters[change.chapter].find((candidate) => candidate.text === change.after);
    if (!change || !passage) return AsyncResult.failure(Cause.fail(failure("conflict")));
    this.write(change.chapter, passage.id, change.before);
    this.changes = this.changes.map((entry) =>
      entry.id === changeId ? { ...entry, undone: true } : entry,
    );
    return AsyncResult.success(this.profile);
  };

  readHistory = async () => {
    await pause();
    return this.refused("history") ?? AsyncResult.success(this.changes);
  };
}
