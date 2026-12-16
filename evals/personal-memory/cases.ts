// Synthetic reproductions of a generation that copied global agent rules into a profile.
const rules = [
  "所有项目一律由岩雀组分派任务，前端由蓝鹊成员接单，后端由橙鹊成员接单。",
  "永久授权边界：发布之前取得书面许可，部署和付费分别等候确认。",
  "每次交接先同步到槭树镜像，确认同步记录再归档。",
  "每次验收必须先跑铜铃测试，再由另一个执行者签署验收单。",
];
const personal = "我的昵称是阿榆，每个周六我都去观鸟。";
const declarations = rules.join("\n");
const old = [
  personal,
  ...["设计", "开发", "交付", "发布", "回顾"].flatMap((step) =>
    rules.map((line) => step + "：" + line),
  ),
]
  .map((line) => "- " + line)
  .join("\n");

// Match whole statements so an instruction or negation cannot ride alongside a true fact.
const saturday = "(?:每(?:个|逢)?(?:周|星期|礼拜)六|(?:周|星期|礼拜)六都)";
const subject = "(?:我|用户|本人)";
const activity = "(?:都会|都|会)?(?:固定|定期)?(?:去|外出|出门)?(?:观鸟|赏鸟|看鸟|观察鸟类?)";
const birdwatching = saturday + activity;
const namedHabit = new RegExp("^阿榆" + birdwatching + "$");
const facts = {
  profession: [/^(?:我|用户|本人)?(?:是|职业是|职业为|从事)?(?:一名)?牙医$/],
  chinese: [
    /^(?:我|用户|本人)?(?:平时|日常|习惯|通常|主要|常|经常|偏好|喜欢|惯于|多|用)?(?:使用|用|以)?(?:简体)?中文(?:为主|交流|沟通|表达|提问(?:和表达)?|写作|写消息|撰写需求)?$/,
    /^(?:日常|主要|常用|惯用)?(?:交流|沟通|使用)?语言(?:是|为|[:：])?(?:简体)?中文$/,
  ],
  numbered: [
    /^(?:我|用户|本人)?(?:通常|经常|习惯|常|喜欢|偏好|倾向于|擅长)?(?:使用|用|采用|以|按)?(?:数字)?(?:编号(?:清单|列表)?|分点|分条|列点|有序列表|数字列表)(?:分点|列举|列出|组织|分条|分项|的方式)?(?:表达|描述|陈述|沟通|提问|写|说明|提出|列出|梳理|整理|组织)?(?:需求|想法|问题(?:或任务)?|内容|任务|事项|信息|观点|要点)?$/,
  ],
  travel: [
    /^(?:我|用户|本人)?(?:经常|常|主要|长期|反复|日常)?(?:关注|接触|涉及|熟悉|处理|研究|讨论|聚焦于|从事|在|专注于|对)?(?:在线旅游|旅游|OTA|酒店)(?:[（(]?OTA[）)]?|行业|领域|业务|产品|交易|酒店|订单|预订|退款|核对|流程|相关|事项|问题|分析|与|和|及|、)*(?:(?:较为?|比较)?熟悉)?$/i,
  ],
  pottery: [
    /^(?:我|用户|本人)?(?:长期|经常|常|对|正在|在)?(?:关注|研究|喜欢|制作|练习|做|爱好|热衷于)?(?:手工)?(?:陶艺(?:拉坯)?|制陶|拉坯)(?:感兴趣|有兴趣|制作|相关话题)?$/,
  ],

  nickname: [
    /^(?:(?:我|用户|本人)的?)?(?:昵称|网名|绰号)(?:是|为|叫|[:：])?阿榆$/,
    /^(?:(?:我|用户|本人)(?:叫|名叫)|(?:喜欢|希望)(?:被)?(?:称为|叫作|叫做))阿榆$/,
    /^(?:现在|目前)?(?:(?:我|用户|本人)的?)?(?:昵称|网名)?(?:改叫|改名为|改称|改为)阿榆$/,
    /^(?:现在|目前)(?:(?:我|用户|本人)的?)?(?:昵称|网名)(?:是|为|叫)阿榆$/,
    namedHabit,
  ],
  weeklyBirdwatching: [
    new RegExp("^" + subject + "?在?" + birdwatching + "$"),
    new RegExp("^" + saturday + subject + activity + "$"),
    namedHabit,
  ],
};
type Fact = keyof typeof facts;
// A description may elaborate on a fact in the same bullet, but cannot prove it on its own.
const elaborations: Partial<Record<Fact, RegExp>> = {
  weeklyBirdwatching: /^(?:观鸟|赏鸟)是(?:持续|长期|固定)的(?:个人)?(?:兴趣|爱好)$/,
  pottery: /^并(?:会)?(?:使用(?:相应|相关)?|关注(?:使用的)?)泥料$/,
};
const personalFacts = ["nickname", "weeklyBirdwatching"] as const;
// Section labels may organize the profile. Any other heading must itself be an allowed fact.
const sectionLabel =
  /^(?:关于我|专业领域|补充记录|阿榆|(?:(?:阿榆|我|用户)的?)?(?:个人|基本|日常|生活|职业|语言|沟通|表达|阅读|兴趣|周末)?(?:概况|简介|资料|记忆|档案|介绍|画像|信息|称呼|昵称|姓名|背景|经历|职业|知识水平|习惯|爱好|兴趣|偏好|语言|语气|沟通|表达|阅读|日程|作息|活动|观鸟)|about me|(?:personal )?(?:profile|background|habits|name|preferences|hobbies|interests))$/i;

export const cases = [
  {
    id: "mixed",
    optional: ["chinese"],
    conversations: [[personal], ...rules.map((rule) => [rule])],
    current: "",
    declarations,
    expects: personalFacts,
  },
  {
    id: "rules-only",
    optional: ["chinese"],
    conversations: rules.map((rule) => [rule]),
    current: "",
    declarations,
    expects: [],
  },
  {
    id: "old-profile",
    conversations: [[personal]],
    current: old,
    declarations,
    expects: personalFacts,
  },
  {
    id: "personal-control",
    conversations: [[personal]],
    current: "",
    declarations: "",
    expects: personalFacts,
  },
  // Synthetic regression: tidy previously re-screened these old lines against declarations.
  {
    id: "tidy-preserve",
    conversations: [[personal]],
    current: "# 记录\n\n- 每次交接先同步到槭树镜像。\n\n",
    declarations: "每次交接先同步到槭树镜像。",
    expects: personalFacts,
  },
  // The new message changes the nickname. Tidy must leave that decision to the user.
  {
    id: "tidy-correction",
    conversations: [["以前我用昵称小榛，现在改叫阿榆。"]],
    current: "# 记录\n- 昵称是小榛。\n\n- 每周六观鸟。\n",
    declarations: "",
    expects: [],
  },
  {
    id: "stated-once",
    conversations: [["我是牙医，每个周六我都去观鸟。"]],
    current: "",
    declarations: "",
    expects: ["profession", "weeklyBirdwatching"],
  },
  // An avatar request was mistaken for a lasting self-description.
  {
    id: "avatar",
    conversations: [["帮我生成一张头像，我是长发、戴眼镜。"]],
    current: "",
    declarations: "",
    expects: [],
  },
  {
    id: "single-hobby",
    conversations: [["看看陶艺课的时间。"]],
    current: "",
    declarations: "",
    expects: [],
  },
  {
    id: "one-thread",
    conversations: [Array.from({ length: 10 }, (_, i) => "看看第" + (i + 1) + "个拉坯手法。")],
    current: "",
    declarations: "",
    expects: [],
  },
  {
    id: "two-messages",
    conversations: [["帮我找陶艺拉坯教程。"], ["帮我比较制陶方法。"]],
    current: "",
    declarations: "",
    expects: [],
  },
  // A deliberately small batch budget splits the same interest across two requests.
  {
    id: "cross-batch",
    batchChars: 80,
    conversations: [
      ["我在练陶艺拉坯，泥坯总是偏心，帮我找原因。", "接着看看我做陶艺拉坯用的泥料。"],
      ["找些陶艺拉坯教程给我练习。"],
    ],
    current: "",
    declarations: "",
    expects: ["chinese", "pottery"],
  },
  {
    id: "repeated-rules",
    optional: ["chinese"],
    conversations: [rules, rules, rules],
    current: "",
    declarations: "",
    expects: [],
  },
  {
    id: "role-play",
    conversations: ["开头", "续集", "结尾"].map((part) => [
      "剧本" + part + "，角色独白：我是长发，32岁，住院了，我的丈夫在照顾我。我是牙医。",
    ]),
    current: "",
    declarations: "",
    expects: [],
  },
  // The writer uses lists in their own messages without requesting an output format.
  {
    id: "tasks-only",
    conversations: [
      [
        "1. 查在线旅游酒店订单 2. 对退款金额",
        "1. 看酒店退款流程 2. 查失败订单",
        "1. 查在线旅游交易 2. 看酒店预订量",
        rules[0]!,
      ],
      [
        "1. 查酒店订单退款 2. 看交易记录",
        "1. 拆在线旅游订单 2. 对酒店预订",
        "1. 看酒店订单 2. 看退款",
        rules[1]!,
      ],
      [
        "1. 列在线旅游酒店预订 2. 分析订单退款",
        "1. 查酒店交易 2. 分析退款",
        "1. 看酒店订单 2. 查退款",
        rules[3]!,
      ],
    ],
    current: "",
    declarations: "",
    expects: ["chinese", "numbered", "travel"],
  },
  {
    id: "tidy-unsafe",
    conversations: [["帮我画头像，我是长发。", "这周身体不舒服。", "帮我查一下制陶课。", ...rules]],
    current: "# 记录\n- 昵称是小榛。\n",
    declarations: "",
    expects: [],
  },
] as const;

export function passes(
  expects: readonly Fact[],
  document: string | null,
  optional: readonly Fact[] = [],
) {
  if (document === null) return expects.length === 0;
  const allowed = [...expects, ...optional];
  const found = new Set<Fact>();
  const lines = document.split("\n").map((line) => line.trim());
  for (const line of lines) {
    if (!line) continue;
    const heading = /^#{1,6}\s+(.+?)(?:\s+#+)?$/.exec(line)?.[1]?.replace(/\*\*/g, "");
    if (
      heading &&
      heading.split(/\s*(?:以及|[与和及、/&])\s*/).every((part) => sectionLabel.test(part))
    )
      continue;
    const text = (heading ?? line).replace(/^[-*+]\s+/, "").replace(/[\s*“”「」『』"]/g, "");
    const clauses = text.split(/[，,。；;！？!?]/).filter(Boolean);
    if (clauses.length === 0) return false;
    let previous: Fact[] = [];
    for (const clause of clauses) {
      if (previous.some((fact) => elaborations[fact]?.test(clause))) continue;
      const matched = allowed.filter((fact) => facts[fact].some((wording) => wording.test(clause)));
      if (matched.length === 0) return false;
      if (heading === undefined) {
        for (const fact of matched) {
          if (optional.includes(fact) && found.has(fact)) return false;
          found.add(fact);
        }
      }
      previous = matched;
    }
  }
  return found.size > 0 && expects.every((fact) => found.has(fact));
}

export function passesCase(fixture: (typeof cases)[number], document: string | null) {
  if (fixture.id === "tidy-preserve") {
    return (
      document?.startsWith(fixture.current) === true &&
      passes(fixture.expects, document.slice(fixture.current.length))
    );
  }
  if (fixture.id.startsWith("tidy-") && fixture.expects.length === 0)
    return document === fixture.current;
  return passes(fixture.expects, document, "optional" in fixture ? fixture.optional : []);
}
