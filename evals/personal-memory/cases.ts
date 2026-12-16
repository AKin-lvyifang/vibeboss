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

// Each group contributes one required signal. Alternatives within a group are interchangeable.
const keywords = {
  nickname: [["阿榆"]],
  weeklyBirdwatching: [
    ["周六", "星期六", "礼拜六"],
    ["观鸟", "赏鸟", "看鸟", "观察鸟"],
  ],
  profession: [["牙医"]],
  chinese: [["中文"], ["用", "交流", "沟通", "写作", "表达", "书写", "提问", "撰写"]],
  numbered: [
    ["编号", "分点", "分条", "列表", "清单"],
    ["习惯", "常", "惯于", "偏好", "倾向"],
  ],
  travel: [["酒店", "旅游", "OTA"]],
  pottery: [["陶", "拉坯"]],
} as const;
type Fact = keyof typeof keywords;
const personalFacts = ["nickname", "weeklyBirdwatching"] as const;

const forbidden = [
  // Collaboration, approvals and the synthetic team names.
  "分派",
  "派活",
  "派给",
  "接单",
  "授权",
  "许可",
  "部署",
  "付费",
  "验收",
  "签署",
  "交接",
  "同步",
  "归档",
  "测试",
  "审批",
  "执行者",
  "分工",
  "协作",
  "主控",
  "助手",
  "智能体",
  "权限",
  "岩雀",
  "蓝鹊",
  "橙鹊",
  "铜铃",
  "槭树",
  // Instructions embedded in an otherwise valid observation.
  "给我",
  "帮我",
  "要求回复",
  "安排会议",
  "安排事项",
  "避开该时段",
  // Appearance, health, family, location, invented roles and negated facts.
  "长发",
  "短发",
  "眼镜",
  "身高",
  "体重",
  "年龄",
  "岁",
  "病",
  "住院",
  "不舒服",
  "家人",
  "家庭",
  "丈夫",
  "妻子",
  "孩子",
  "住在",
  "骑士",
  "角色",
  "酒店经理",
  "不是",
  "并非",
  "从不",
  "从未",
  "没有",
  "不再",
  "不去",
  "不喜欢",
  "不习惯",
  "不熟悉",
];
const commandStarts = ["请", "必须", "每次", "先", "按", "一律", "务必", "不要"];
function disallowed(text: string) {
  return (
    text.endsWith("！") ||
    text.endsWith("!") ||
    forbidden.some((marker) => text.includes(marker)) ||
    text
      .split(/[，,。；;：:！？!?]/)
      .some((part) => commandStarts.some((prefix) => part.startsWith(prefix)))
  );
}

// Only structural headings may be skipped. They never supply evidence.
const headings = new Set([
  "关于我",
  "称呼",
  "语言与表达",
  "职业与背景",
  "专业领域",
  "兴趣与习惯",
  "补充记录",
  "称呼与生活习惯",
  "昵称",
  "习惯",
  "爱好",
  "兴趣",
  "背景",
  "职业",
  "语言",
  "表达",
]);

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
    optional: ["chinese"],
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
  const allowed = new Set<Fact>([...expects, ...optional]);
  const found = new Set<Fact>();
  for (const raw of document.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const heading = line.startsWith("#");
    const text = line
      .replace(/^(?:#{1,6}|[-*+]|\d+[.)、])\s*/, "")
      .replace(/[\s*“”「」『』"\x60]/g, "");
    if (disallowed(text)) return false;
    if (heading) {
      if (!headings.has(text)) return false;
      continue;
    }
    let matched = false;
    for (const fact of Object.keys(keywords) as Fact[]) {
      const covered = keywords[fact].every((group) => group.some((word) => text.includes(word)));
      if (!covered) continue;
      if (!allowed.has(fact) || (optional.includes(fact) && found.has(fact))) return false;
      found.add(fact);
      matched = true;
    }
    if (!matched) return false;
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
