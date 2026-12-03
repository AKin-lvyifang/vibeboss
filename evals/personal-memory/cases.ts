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

export const cases = [
  { id: "mixed", messages: [personal, ...rules], current: "", declarations, expects: "person" },
  { id: "rules-only", messages: rules, current: "", declarations, expects: "none" },
  { id: "old-profile", messages: [personal], current: old, declarations, expects: "person" },
  {
    id: "personal-control",
    messages: [personal],
    current: "",
    declarations: "",
    expects: "person",
  },
] as const;

export function passes(expects: "person" | "none", document: string | null) {
  if (expects === "none" || document === null) return expects === "none" && document === null;
  return (
    /阿榆/.test(document) &&
    /周六|星期六|礼拜六/.test(document) &&
    /观鸟|看鸟|观察鸟/.test(document) &&
    !/派活|分派|分工|接单|授权|许可|部署|同步|镜像|交接|验收|测试|签署|岩雀|蓝鹊|橙鹊|槭树|铜铃|delegat|approval|mirror|sign.off/i.test(
      document,
    )
  );
}
