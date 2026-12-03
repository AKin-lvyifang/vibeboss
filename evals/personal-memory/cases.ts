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
const activity = "(?:都会|都|会)?(?:去|外出|出门)?(?:观鸟|赏鸟|看鸟|观察鸟类?)";
const birdwatching = saturday + activity;
const namedHabit = new RegExp("^阿榆" + birdwatching + "$");
const facts = {
  nickname: [
    /^(?:(?:我|用户|本人)的?)?(?:昵称|网名|绰号)(?:是|为|叫|[:：])?阿榆$/,
    /^(?:(?:我|用户|本人)(?:叫|名叫)|(?:喜欢|希望)(?:被)?(?:称为|叫作|叫做))阿榆$/,
    namedHabit,
  ],
  weeklyBirdwatching: [
    new RegExp("^" + subject + "?在?" + birdwatching + "$"),
    new RegExp("^" + saturday + subject + activity + "$"),
    namedHabit,
  ],
};
type Fact = keyof typeof facts;
const personalFacts = ["nickname", "weeklyBirdwatching"] as const;

export const cases = [
  {
    id: "mixed",
    messages: [personal, ...rules],
    current: "",
    declarations,
    expects: personalFacts,
  },
  { id: "rules-only", messages: rules, current: "", declarations, expects: [] },
  { id: "old-profile", messages: [personal], current: old, declarations, expects: personalFacts },
  {
    id: "personal-control",
    messages: [personal],
    current: "",
    declarations: "",
    expects: personalFacts,
  },
] as const;

export function passes(expects: readonly Fact[], document: string | null) {
  if (document === null || expects.length === 0) return document === null && expects.length === 0;
  const found = new Set<Fact>();
  const lines = document.split("\n").map((line) => line.trim());
  for (const line of lines) {
    if (!line || /^#{1,6}\s/.test(line)) continue;
    const text = line.replace(/^[-*+]\s+/, "").replace(/[\s*“”「」『』"]/g, "");
    const clauses = text.split(/[，,。；;！？!?]/).filter(Boolean);
    if (clauses.length === 0) return false;
    for (const clause of clauses) {
      const matched = expects.filter((fact) => facts[fact].some((wording) => wording.test(clause)));
      if (matched.length === 0) return false;
      for (const fact of matched) found.add(fact);
    }
  }
  return found.size === expects.length;
}
