import { ProjectId, ThreadId } from "./baseSchemas.ts";
import type { MemoryProposal, MemoryProposalItem } from "./vibebossMemoryProposal.ts";

const threadId = ThreadId.make("example-main");
const projectId = ProjectId.make("example-project");
function item(
  itemId: string,
  text: string,
  kind: MemoryProposalItem["destination"]["kind"],
  label: string,
  section: string,
  global = true,
): MemoryProposalItem {
  return {
    itemId,
    text,
    revision: 1,
    changeKind: "append",
    destination: {
      kind,
      label,
      section,
      scope: global ? "global" : "project",
      ...(global ? {} : { projectId }),
    },
    state: "pending",
    allowedActions: ["accept", "decline"],
  };
}
function card(
  proposalId: string,
  source: string,
  items: readonly MemoryProposalItem[],
  origin: MemoryProposal["origin"] = "manual",
): MemoryProposal {
  return { proposalId, threadId, source, items, origin, revision: 1 };
}
const notes = [
  item(
    "undo",
    "每个自动动作和一键动作都要能撤销，并留下看得见的痕迹。",
    "file",
    "项目评审要点",
    "系统替用户做决定的界面",
    false,
  ),
  item("hud", "耳朵里只放短状态，标题放下方面板。", "file", "项目评审要点", "灵动岛", false),
  item("copy", "按钮写点了以后会发生什么。", "file", "技能 Fdesign-review", "文案"),
];
const pit = item(
  "button",
  "别做成：按钮写「确认草稿」。要做成：写点了以后的结果，如「记下来」。",
  "pitfall",
  "避坑记忆",
  "uiCopy",
);
const rule = item("release", "打包发版交给 QA 跑发版脚本。", "lead_rules", "主控规则", "写代码");
export const memoryProposalExamples = {
  standards: card("standards", "规范评审", notes),
  pitfall: card(
    "pitfall",
    "记忆页文案调整",
    [{ ...pit, changeKind: "add", state: "saved", allowedActions: ["undo"] }],
    "auto",
  ),
  personal: card("personal", "Q1 规划讨论", [
    item(
      "background",
      "十二月起带两位新人，除产品工作外兼做团队管理。",
      "personal",
      "个人记忆",
      "背景",
    ),
  ]),
  rules: card("rules", "发版", [{ ...rule, changeKind: "replace" }]),
  members: card("members", "团队调整", [
    { ...rule, text: "发版交给 QA，并将 QA 的思考档位从 medium 调为 high。", changeKind: "edit" },
  ]),
  partial: card(
    "partial",
    "规范评审",
    notes.map((row, i) =>
      i === 1
        ? { ...row, error: { code: "conflict", detail: "同名小节不唯一。" } }
        : { ...row, state: "saved", allowedActions: ["undo"] },
    ),
  ),
  autoUndone: card(
    "undone",
    "记忆页文案调整",
    [{ ...pit, changeKind: "add", state: "undone", allowedActions: ["redo"] }],
    "auto",
  ),
} satisfies Record<string, MemoryProposal>;
