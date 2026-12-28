import { specIntro, chars, MAX_INTRO } from "./ProjectMemoryText.ts";
// oxlint-disable effecttsgo/node-builtin-import -- stable revisions and project log IDs.
import type { NodeId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { VibeBossError, type VibeBossMember } from "@t3tools/contracts/vibeboss";
import type {
  MemoryProposalAction,
  MemoryProposalItem,
  MemoryProposalOperation,
  MemoryProposalPreview,
} from "@t3tools/contracts/vibebossMemoryProposal";
import { diffLines } from "diff";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";
import * as NodeCrypto from "node:crypto";
import { roster, textChanges } from "./HistoryChanges.ts";
import * as Rules from "./VibeBoss.ts";
import * as Config from "./VibeBossProposalConfig.ts";
import * as File from "./VibeBossProposalFile.ts";
import * as Pitfall from "./VibeBossProposalPitfall.ts";
import * as Project from "./VibeBossProposalProject.ts";

export interface WriteIntent {
  action: typeof MemoryProposalAction.Type;
  resume: boolean;
  requestId: string;
  saveIntent: Effect.Effect<void, SqlError.SqlError, SqlClient.SqlClient>;
}
export interface Origin {
  threadId: ThreadId;
  projectId: ProjectId;
  title: string;
  runId: RunId;
  nodeId: NodeId;
}
export type Operation =
  | MemoryProposalOperation
  | Config.ConfigOperation
  | { kind: "pitfall_change"; change: Pitfall.Change };
export interface Delta {
  before: string;
  after: string;
  path?: string;
  absent?: boolean;
  epoch?: string;
  token?: string;
  reverseToken?: string;
  savedAt?: string;
  team?: { before: readonly VibeBossMember[]; after: readonly VibeBossMember[] };
  patch?: Pitfall.Patch;
}
export interface Target {
  op: Operation;
  display: MemoryProposalItem;
  guard?: string;
  delta?: Delta;
  ruleChanges?: "leadRules" | "members" | "both";
}

export function changedRuleFields(
  op: Extract<Operation, { kind: "rule_draft" }>,
  before: { leadRules: string; members: readonly VibeBossMember[] },
): Target["ruleChanges"] {
  const members = roster(before.members) !== roster(op.members);
  if (before.leadRules !== op.leadRules) return members ? "both" : "leadRules";
  return members ? "members" : undefined;
}
export const fail = (detail: string) => new VibeBossError({ detail });
const safely = <A>(f: () => A) =>
  Effect.try({ try: f, catch: (e) => fail(e instanceof Error ? e.message : "目的地无效。") });
const registered = Effect.fn("MemoryProposal.registered")(function* (origin: Origin, path: string) {
  const files = yield* Rules.readMemoryProposalFiles;
  return yield* safely(() => File.registeredFile(files, path, origin.projectId));
});
const changeOf = (
  op: Extract<Operation, { kind: "pitfall" | "pitfall_change" }>,
): Pitfall.Change => {
  if (op.kind === "pitfall_change") return op.change;
  const { kind: _kind, ...fields } = op;
  return { kind: "add", fields };
};
const labelFor = {
  personal: "个人记忆",
  pitfall: "避坑记忆",
  lead_rules: "主控规则",
  project_memory: "项目记忆",
  file: "文件",
} as const;
const displayKind = (op: Operation) =>
  op.kind === "rule_draft"
    ? "lead_rules"
    : op.kind === "personal_edit"
      ? "personal"
      : op.kind === "pitfall_change"
        ? "pitfall"
        : op.kind;
export function summarizeText(text: string) {
  const textTruncated = text.length > 600;
  return {
    text: textTruncated ? text.slice(0, 599).replace(/[\uD800-\uDBFF]$/u, "") + "…" : text,
    textTruncated,
  };
}
function describeChange(
  op: Operation,
  d: Delta,
): { text: string; changeKind: MemoryProposalItem["changeKind"] } {
  switch (op.kind) {
    case "pitfall":
    case "pitfall_change": {
      const kind = op.kind === "pitfall" ? "add" : op.change.kind;
      return {
        text: kind === "remove" ? d.before : d.after,
        changeKind: Pitfall.displayKind(kind),
      };
    }
    case "rule_draft":
    case "personal_edit": {
      const team = d.team ? textChanges(roster(d.team.before), roster(d.team.after)) : "";
      return {
        text: [team, textChanges(d.before, d.after)].filter(Boolean).join("\n"),
        changeKind: op.kind === "rule_draft" && op.restoreId ? "restore" : "edit",
      };
    }
    case "lead_rules":
      if (op.mode === "replace")
        return { text: "− " + op.before + "\n+ " + op.after, changeKind: "replace" };
      return { text: op.text, changeKind: "append" };
    default:
      return { text: op.text, changeKind: "append" };
  }
}
export const plan = Effect.fn("MemoryProposal.plan")(function* (origin: Origin, target: Target) {
  const { op } = target;
  let d: Delta;
  switch (op.kind) {
    case "file": {
      const entry = yield* registered(origin, op.path);
      if (
        entry.projectId !== target.display.destination.projectId ||
        entry.label !== target.display.destination.label
      )
        return yield* fail("文件登记已经改变。");
      const before = yield* File.readRegistered(entry.path);
      d = {
        before,
        after: yield* safely(() => File.appendMarkdown(before, op.text, op.section)),
        path: entry.path,
      };
      break;
    }
    case "project_memory":
      d = yield* Project.plan(origin, op.path, op.text, op.section);
      break;
    case "pitfall":
    case "pitfall_change":
      d = yield* Pitfall.plan(origin, changeOf(op));
      break;
    default:
      d = yield* Config.plan(op, target.guard);
  }
  return { ...d, token: NodeCrypto.randomUUID() };
});
export const prepare = Effect.fn("MemoryProposal.prepare")(function* (
  origin: Origin,
  op: Operation,
  itemId: string,
) {
  const kind = displayKind(op);
  const entry = op.kind === "file" ? yield* registered(origin, op.path) : null;
  const projectId =
    entry?.projectId ?? (op.kind === "project_memory" ? origin.projectId : undefined);
  const section =
    op.kind === "project_memory"
      ? op.path === "decisions.md"
        ? op.path
        : (op.section ?? op.path)
      : "section" in op
        ? op.section
        : op.kind === "personal_edit"
          ? op.edit.section
          : op.kind === "pitfall"
            ? op.scene
            : undefined;
  const target: Target = {
    op,
    display: {
      itemId,
      revision: 0,
      changeKind: "append",
      text: "",
      state: "pending",
      allowedActions: ["accept", "decline"],
      destination: {
        kind,
        label: entry?.label ?? labelFor[kind],
        scope: projectId ? "project" : "global",
        ...(projectId ? { projectId } : {}),
        ...(section ? { section } : {}),
      },
    },
  };
  const d = yield* plan(origin, target);
  if (op.kind === "project_memory" && op.path.startsWith("spec/")) {
    const intro = specIntro(d.after).intro;
    if (!intro || chars(intro) > MAX_INTRO)
      return yield* fail(
        `规范介绍共 ${chars(intro)} 字，上限 ${MAX_INTRO} 字。新规范请在一级标题下写“介绍：用途和阅读时机”，已有规范请先用 project_memory_write 补 intro。`,
      );
  }
  if (d.epoch) target.guard = d.epoch;
  if (op.kind === "rule_draft" && d.team) {
    const changes = changedRuleFields(op, { leadRules: d.before, members: d.team.before });
    if (changes) target.ruleChanges = changes;
  }
  const { text, changeKind } = describeChange(op, d);
  if (!text.trim()) return yield* fail("没有需要保存的变更。");
  target.display = { ...target.display, ...summarizeText(text.trim()), changeKind };
  return target;
});
export const apply = Effect.fn("MemoryProposal.apply")(function* (
  origin: Origin,
  target: Target,
  d: Delta,
  intent: WriteIntent,
) {
  const { action, resume } = intent;
  const reverse = action === "undo";
  const { op } = target;
  switch (op.kind) {
    case "file": {
      const entry = yield* registered(origin, op.path);
      if (
        entry.path !== d.path ||
        entry.projectId !== target.display.destination.projectId ||
        entry.label !== target.display.destination.label
      )
        return yield* fail("文件登记已经改变。");
      const before = reverse ? d.after : d.before,
        after = reverse ? d.before : d.after,
        current = yield* File.readRegistered(entry.path);
      if (resume && current === after) return {};
      if (current !== before) return yield* fail("文件之后又改过，请先撤销后一次写入。");
      yield* File.replaceRegistered(entry.path, before, after);
      return {};
    }
    case "project_memory":
      yield* Project.apply(origin, op.path, d, reverse, resume);
      return { viewTarget: { id: op.path } };
    case "pitfall":
    case "pitfall_change":
      if (!d.patch) return yield* fail("找不到避坑记忆的写入凭据。");
      yield* Pitfall.apply(d.patch, intent);
      return { viewTarget: { id: d.patch.entryId } };
    default:
      return yield* Config.apply(origin, op, d, reverse, resume);
  }
});
export const preview = Effect.fn("MemoryProposal.previewTarget")(function* (
  origin: Origin,
  target: Target,
) {
  let d = target.delta;
  if (
    !d ||
    target.display.state === "pending" ||
    target.op.kind === "file" ||
    target.op.kind === "project_memory"
  ) {
    const live = yield* plan(origin, target);
    if (!d || target.display.state === "pending") d = live;
    else if (d.path !== live.path) return yield* fail("目标的真实路径已经改变。");
  }
  const changes = (before: string, after: string) => {
    const parts = diffLines(before, after);
    return {
      before: parts
        .filter((p) => p.removed)
        .map((p) => p.value)
        .join(""),
      after: parts
        .filter((p) => p.added)
        .map((p) => p.value)
        .join(""),
      context:
        parts.length > 1 && parts[0] && !parts[0].removed && !parts[0].added
          ? parts[0].value.trimEnd().split("\n").slice(-3).join("\n")
          : "",
    };
  };
  const diff = changes(d.before, d.after);
  const members = d.team ? changes(roster(d.team.before), roster(d.team.after)) : undefined;
  return {
    itemRevision: target.display.revision,
    fullText: describeChange(target.op, d).text.trim(),
    ...(target.display.savedAt ? { savedAt: target.display.savedAt } : {}),
    destination: target.display.destination,
    ...(d.path ? { displayPath: d.path } : {}),
    context: diff.context,
    changes: { before: diff.before, after: diff.after },
    ...(members ? { memberChanges: { before: members.before, after: members.after } } : {}),
    ...(target.display.viewTarget ? { viewTarget: target.display.viewTarget } : {}),
  } satisfies typeof MemoryProposalPreview.Type;
});
