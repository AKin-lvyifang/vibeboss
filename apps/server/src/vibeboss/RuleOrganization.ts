// oxlint-disable-next-line effecttsgo/node-builtin-import -- unguessable preview and undo handles
import * as NodeCrypto from "node:crypto";
import type { ServerProvider } from "@t3tools/contracts/server";
import type {
  ApplyOrganizationInput,
  ApplyOrganizationResult,
  OrganizeInput,
  OrganizeResult,
  RuleRef,
  UndoOrganizationInput,
  VibeBossConfig,
  VibeBossError,
  VibeBossState,
} from "@t3tools/contracts/vibeboss";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Rules from "./VibeBoss.ts";
import * as Versions from "./RulesVersions.ts";
import { template } from "./RuleOrganizationPrompt.ts";

const line = Schema.Int.check(Schema.isGreaterThan(0));
const reference = Schema.Struct({ id: Schema.NonEmptyString, line });
const answer = Schema.Struct({
  common: Schema.String,
  remove: Schema.Record(Schema.String, Schema.Array(line)),
  merged: Schema.Array(Schema.Struct({ text: Schema.String, from: Schema.Array(reference) })),
  conflicts: Schema.Array(Schema.Struct({ from: Schema.Array(reference), reason: Schema.String })),
});
const json = Schema.fromJsonString(answer);
const decode = Schema.decodeUnknownEffect(json);
const decodeEscaped = Schema.decodeUnknownEffect(Schema.fromJsonString(json));

// Number nonempty lines, retaining their original line endings and all unnumbered whitespace.
function document(text: string) {
  const numbered: string[] = [];
  const parts = (text.match(/[^\r\n]*(?:\r\n|\n|\r)|[^\r\n]+$/gu) ?? []).map((raw) => {
    const value = raw.replace(/[\r\n]+$/u, "");
    return { raw, no: value.trim() ? numbered.push(value) : 0 };
  });
  return {
    print: numbered.map((s, i) => `${i + 1}| ${s}`).join("\n") || "（空）",
    line: (n: number) => numbered[n - 1],
    remove: (lines: Set<number>) =>
      parts
        .filter((p) => !lines.has(p.no))
        .map((p) => p.raw)
        .join(""),
  };
}

function materials(state: VibeBossState) {
  const { config, targets } = state;
  const common = document(config.commonRules ?? "");
  const personal = document(config.sharedRules ?? "");
  const lead = document(config.leadRules);
  const docs = new Map([
    ["common", common],
    ["personal", personal],
    ["lead", lead],
  ]);
  const declarations = targets.map((t) => {
    const doc = document(config.perAgent[t.id] ?? "");
    docs.set(t.id, doc);
    return `<document id="${t.id}" name="${t.label} 全局声明">\n${doc.print}\n</document>`;
  });
  const values: Record<string, string> = {
    COMMON: common.print,
    PERSONAL: personal.print,
    LEAD_RULES: lead.print,
    LEAD: targets.find((t) => t.isLead)?.label ?? "当前主控",
    DOCUMENTS: declarations.join("\n\n"),
  };
  const prompt = template.replace(/\{\{([A-Z_]+)\}\}/gu, (_, key: string) => values[key]!);
  return { docs, prompt };
}

const invalid = () => Versions.error("整理结果无法读取或引用了无效行号，请重新整理。");
const empty = () => Versions.error("通用规则为空，不能删除原声明。");
const stale = () => Versions.error("配置、智能体名单或规则文件已变化，请重新整理。");

function preview(
  state: VibeBossState,
  docs: ReturnType<typeof materials>["docs"],
  result: typeof answer.Type,
): OrganizeResult {
  const ref = ({ id, line }: typeof reference.Type): RuleRef => {
    const text = docs.get(id)?.line(line);
    if (text === undefined) throw invalid();
    return { id, line, text };
  };
  const conflicts = result.conflicts.map((c) => ({ ...c, from: c.from.map(ref) }));
  const merged = result.merged.map((m) => ({ ...m, from: m.from.map(ref) }));
  const protectedLines = new Set(conflicts.flatMap((c) => c.from.map((r) => r.id + "\0" + r.line)));
  const changes = [];
  for (const [targetId, lines] of Object.entries(result.remove)) {
    if (!docs.has(targetId)) throw invalid();
    for (const n of lines) ref({ id: targetId, line: n });
    if (targetId === "personal" || targetId === "lead" || targetId === "common") continue;
    const remove = new Set(lines.filter((n) => !protectedLines.has(targetId + "\0" + n)));
    if (!remove.size) continue;
    changes.push({
      targetId,
      remove: [...remove].sort((a, b) => a - b),
      remaining: docs.get(targetId)!.remove(remove),
    });
  }
  return {
    previewId: NodeCrypto.randomUUID(),
    baseVersion: state.configVersion,
    common: result.common,
    changes,
    merged,
    conflicts,
  };
}

const signature = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
function revision(state: VibeBossState) {
  return signature([
    state.configVersion,
    state.targets,
    state.files.map((f) => [f.fileId, f.fileVersion, f.status]),
  ]);
}
type Providers = Effect.Effect<readonly ServerProvider[]>;
type Ask = (
  prompt: string,
  state: VibeBossState,
  providers: readonly ServerProvider[],
) => Effect.Effect<string, VibeBossError>;
const previews = new Map<string, { key: string; result: OrganizeResult }>();
const undos = new Map<string, { key: string; id: string; config: VibeBossConfig }>();

export const organize = Effect.fn("RuleOrganization.organize")(function* (
  input: OrganizeInput,
  providers: Providers,
  ask: Ask,
) {
  const agents = yield* providers;
  const state = yield* Versions.serialized(Rules.getState(agents));
  if (state.configVersion !== input.expectedVersion) return yield* stale();
  if (state.files.some((f) => f.status === "error"))
    return yield* Versions.error("部分规则文件无法读取，请修复后重新整理。");
  const { docs, prompt } = materials(state);
  const output = yield* ask(prompt, state, agents);
  // Some transcription responses retain the outer JSON string's escaping.
  // Decode that layer once, with exactly the same schema and no content repair.
  const parsed = yield* decode(output).pipe(
    Effect.catch(() => decodeEscaped(`"${output.trim()}"`)),
    Effect.mapError(invalid),
  );
  const result = yield* Effect.try({ try: () => preview(state, docs, parsed), catch: invalid });
  if (!result.common.trim() && result.changes.length) return yield* empty();
  previews.set(state.configPath, { key: revision(state), result });
  return result;
});

export const applyOrganization = Effect.fn("RuleOrganization.apply")(function* (
  input: ApplyOrganizationInput,
  providers: Providers,
) {
  const agents = yield* providers;
  const state = yield* Rules.getState(agents);
  const pending = previews.get(state.configPath);
  if (
    !pending ||
    pending.result.previewId !== input.previewId ||
    state.configVersion !== input.expectedVersion ||
    revision(state) !== pending.key
  )
    return yield* stale();
  if (!input.common.trim() && pending.result.changes.length) return yield* empty();
  const perAgent = { ...state.config.perAgent };
  for (const change of pending.result.changes) perAgent[change.targetId] = change.remaining;
  const saved = yield* Rules.saveConfig(
    { ...state.config, commonRules: input.common, perAgent },
    agents,
  );
  const undoId = NodeCrypto.randomUUID();
  previews.delete(state.configPath);
  undos.set(state.configPath, { key: revision(saved.state), id: undoId, config: state.config });
  return { ...saved, undoId } satisfies ApplyOrganizationResult;
}, Versions.serialized);

export const undoOrganization = Effect.fn("RuleOrganization.undo")(function* (
  input: UndoOrganizationInput,
  providers: Providers,
) {
  const agents = yield* providers;
  const state = yield* Rules.getState(agents);
  const undo = undos.get(state.configPath);
  if (
    !undo ||
    undo.id !== input.undoId ||
    input.expectedVersion !== state.configVersion ||
    revision(state) !== undo.key
  )
    return yield* Versions.error("整理后内容已变化或撤销记录已失效，无法撤销。");
  const result = yield* Rules.saveConfig(undo.config, agents);
  undos.delete(state.configPath);
  previews.delete(state.configPath);
  return result;
}, Versions.serialized);
