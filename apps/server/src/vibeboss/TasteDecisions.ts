import { type TasteEntry, TasteFields, isTasteScene } from "@t3tools/contracts/vibebossTaste";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { type Change, sameSource } from "./TasteChanges.ts";
import { suggestion } from "./TasteLinks.ts";

const short = (limit: number) => Schema.Trim.check(Schema.isNonEmpty(), Schema.isMaxLength(limit));
const quote = short(300);
const extractedFields = TasteFields.mapFields(({ scene: _scene, ...fields }) => fields);
const generated = {
  generalUi: Schema.optionalKey(Schema.Boolean),
  question: Schema.optionalKey(short(600)),
  related: Schema.optionalKey(Schema.Array(suggestion)),
};
const addition = {
  ...generated,
  fields: Schema.Struct({ ...extractedFields.fields, scene: Schema.optionalKey(Schema.Unknown) }),
  scriptable: Schema.NullOr(short(300)),
  quote,
};
const id = Schema.NonEmptyString;
const Result = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("skip") }),
  Schema.Struct({ kind: Schema.Literals(["match", "duplicate"]), id, quote }),
  Schema.Struct({ kind: Schema.Literal("new"), ...addition }),
  Schema.Struct({
    kind: Schema.Literal("merge"),
    id,
    quote,
    ...generated,
    condition: Schema.optionalKey(short(240)),
    exception: Schema.optionalKey(short(400)),
  }),
  Schema.Struct({
    kind: Schema.Literal("supersede"),
    id,
    ...addition,
    subject: Schema.optionalKey(short(120)),
  }),
]);
export const readResult = Schema.decodeUnknownOption(Result);
export type Decision = typeof Result.Type;

const permanent =
  /以后|今后|一律|长期|从现在起|往后|从今|始终|永久|默认|永远|今後|always|from now on|going forward|henceforth|permanently|no longer/iu;
const narrow =
  /仅限|只在|仅在|只有|仅当|除非|例外|除外|除了|但凡|仅适用|只针对|如果|当.+时|unless|except|\bonly\b|\bwhen\b/iu;
const reversal =
  /取消|废除|作废|废止|反过来|改成|改为|改用|不再|不要再|允许|禁止|别再|都用|统一用|不允许|instead|replace|stop|no longer|reverse|allow|never|cancel|abolish/iu;
const tentative =
  /[?？]|这次|这回|这张|这幅|此图|本次|本轮|这一轮|这轮|暂时|临时|先用|先试|考虑一下|还没定|举例|例如|引用如下|原文如下|这一次|this time|just for|for now|one.off|for example|temporarily/iu;
export function bypassScreen(text: string) {
  return (
    permanent.test(text) ||
    narrow.test(text) ||
    reversal.test(text) ||
    /改口|补充|特例|例外|豁免|除.*外|exception/iu.test(text)
  );
}

// Removing a rule requires affirmative evidence in the owner's words. Matching
// a verb somewhere in a sentence and a shared modifier is not enough.
function reviewReplacement(
  user: string,
  decision: Extract<Decision, { kind: "supersede" }>,
  old: TasteEntry,
  source: TasteEntry["sources"][number],
): Change | "replace" | null {
  const { subject, quote: exact, fields } = decision;
  if (
    !permanent.test(exact) ||
    (old.editedByUser &&
      DateTime.makeUnsafe(old.updatedAt).epochMilliseconds >
        DateTime.makeUnsafe(source.at).epochMilliseconds) ||
    old.sources.some((s) => s.at > source.at) ||
    /(^|\n)\s*>|```|<\w+[^>]*>|(?:原文|引用|示例|转述|他说|她说|粘贴)[：:]|[“「‘"『]|翻译|translate/iu.test(
      user,
    )
  )
    return null;
  const target = { id: old.id, expectedVersion: old.version, source };
  const duplicate = { kind: "duplicate", ...target } as const;
  const same = fields.avoid === old.avoid && fields.want === old.want;
  const scopeMatches =
    fields.scene === old.scene &&
    fields.recallWhen === old.recallWhen &&
    (fields.exception ?? "") === (old.exception ?? "");
  if (old.editedByUser && !exact.includes(old.title)) return null;

  // Require a complete object, never just a common prefix of different objects.
  const object =
    subject &&
    [...subject].length >= 2 &&
    [
      old.want,
      old.avoid,
      old.title.replace(/^(?:禁止|允许|不要|必须|避免|别再|禁用|使用|改用|不再)/u, ""),
    ].includes(subject)
      ? subject
      : undefined;
  const clauses = user
    .split(/[，,。；;！!\n]+/u)
    .map((part) => part.trim())
    .filter(Boolean);
  const first = (clauses[0] ?? "").replace(
    /^(?:以后|今后|一律|长期|从现在起|往后|从今|始终|永久|默认|永远|今後|from now on|always|going forward)\s*/iu,
    "",
  );
  if (
    same ||
    (object &&
      exact.includes(object) &&
      (/(?:别|不要|不能|不许|不得|并未|不想|不应)(?:再)?(?:取消|废除|作废|改为|改用)/u.test(
        first,
      ) ||
        first.replace(/^(?:继续|仍然|还是|保持|照旧)/u, "") === old.title ||
        first === "保持" + old.want))
  )
    return duplicate;

  // Only accept a direct swap or an explicit cancellation of the named
  // rule. A qualifier anywhere outside the quote still constrains the request.
  const swapped = fields.want === old.avoid && fields.avoid === old.want;
  if (object && exact.includes(object) && scopeMatches && swapped) {
    const positive = [
      "允许",
      "改为",
      "改用",
      "使用",
      "统一用",
      "都用",
      "必须用",
      "一律用",
      "采用",
      "allow ",
      "use ",
    ];
    const negative = [
      "禁止",
      "禁用",
      "避免",
      "不再使用",
      "不再用",
      "不要",
      "别再用",
      "never use ",
      "forbid ",
    ];
    const actions = (object === old.avoid ? positive : object === old.want ? negative : []).map(
      (verb) => verb + object,
    );
    const cancel = ["取消", "废除", "作废", "废止"].some(
      (verb) => first === verb + old.title || first === verb + old.title + "这条规则",
    );
    const support = [
      ...actions,
      ...positive.map((verb) => verb + fields.want),
      ...negative.map((verb) => verb + fields.avoid),
    ];
    if (
      (cancel || actions.includes(first)) &&
      clauses.slice(1).every((part) => support.includes(part)) &&
      exact.includes(first) &&
      !narrow.test(user)
    )
      return "replace";

    // Copy only the explicit restriction, not a model's general replacement.
    const action = actions.find((item) => first.endsWith(item));
    if (action) {
      const prefix = first.slice(0, -action.length);
      const scope = prefix.replace(/^(?:仅在|只在|仅限|只限|只针对|仅针对|在)/u, "").trim();
      const othersUnchanged =
        clauses.length === 2 &&
        /^(?:其他|其它|其余|剩余).*(?:照旧|不变|保持原样)$/u.test(clauses[1]!);
      if (
        (othersUnchanged || (clauses.length === 1 && prefix !== scope)) &&
        /^[\p{L}\d -]{2,30}$/u.test(scope) &&
        !/(?:不|别|继续|取消|保持|禁止|允许|例外)/u.test(scope) &&
        exact.includes(scope) &&
        exact.includes(action)
      ) {
        if (old.editedByUser || old.exception?.includes(scope)) return duplicate;
        return { kind: "merge", ...target, exception: scope };
      }
    }
  }
  // An independently evidenced instruction can be kept separately, never
  // using the protected original as the eviction candidate at capacity.
  if (
    !isTasteScene(fields.scene) ||
    (old.editedByUser && !exact.includes(fields.title)) ||
    (!exact.includes(fields.want) && !exact.includes(fields.title)) ||
    (!scopeMatches && fields.want === old.avoid && !exact.includes(fields.recallWhen))
  )
    return null;
  return {
    kind: "add",
    source,
    fields: { ...fields, scene: fields.scene },
    scriptable: decision.scriptable,
    preserveId: old.id,
  };
}

// The model proposes a delta. Only ids and evidence from this extraction can authorize a write.
export function resolveChange(
  decision: Decision,
  user: string,
  sourceInfo: Omit<TasteEntry["sources"][number], "quote">,
  catalog: readonly TasteEntry[],
): Change | null {
  if (decision.kind === "skip" || tentative.test(user) || !user.includes(decision.quote))
    return null;
  const source = { ...sourceInfo, quote: decision.quote };
  const old = "id" in decision ? catalog.find((e) => e.id === decision.id) : undefined;
  if ("id" in decision && !old) return null;
  if (old?.sources.some((s) => sameSource(s, source))) return null;
  const proposed = "related" in decision ? decision.related : undefined;
  const related = proposed?.filter(
    (r, i) =>
      r.id !== old?.id &&
      catalog.some((e) => e.id === r.id) &&
      proposed.findIndex((s) => s.id === r.id) === i,
  );
  const extra = {
    ...("generalUi" in decision ? { generalUi: decision.generalUi } : {}),
    ...("question" in decision && decision.question ? { question: decision.question } : {}),
    ...(related && related.length === proposed?.length ? { related } : {}),
  };
  if (decision.kind === "new" || decision.kind === "supersede") {
    const { scene } = decision.fields;
    if (!isTasteScene(scene)) return null;
    const addition = {
      source,
      fields: { ...decision.fields, scene },
      scriptable: decision.scriptable,
      ...extra,
    };
    if (decision.kind === "new") {
      // A repeated extraction or a parallel tool write can already have saved the same rule.
      const fields = addition.fields;
      const identical = catalog.find(
        (e) =>
          e.scene === fields.scene &&
          e.title === fields.title &&
          e.want === fields.want &&
          e.avoid === fields.avoid &&
          e.recallWhen === fields.recallWhen &&
          (e.exception ?? "") === (fields.exception ?? ""),
      );
      if (!identical) return { kind: "add", ...addition };
      if (identical.sources.some((s) => sameSource(s, source))) return null;
      return { kind: "duplicate", source, id: identical.id, expectedVersion: identical.version };
    }
    if (!old) return null;
    const review = reviewReplacement(user, decision, old, source);
    if (review !== "replace") return review;
    return { kind: "supersede", id: old.id, expectedVersion: old.version, ...addition };
  }
  if (!old) return null;
  const target = { id: old.id, expectedVersion: old.version, source };
  if (decision.kind !== "merge") return { kind: "duplicate", ...target };
  if (old.sources.some((s) => s.at > source.at)) return null;
  const { condition, exception } = decision;
  if (
    (!condition && !exception) ||
    (condition && !decision.quote.includes(condition)) ||
    (exception && !decision.quote.includes(exception))
  )
    return null;
  if (
    old.editedByUser ||
    ((!condition || old.recallWhen.includes(condition)) &&
      (!exception || old.exception?.includes(exception)))
  )
    return { kind: "duplicate", ...target };
  return {
    kind: "merge",
    ...target,
    ...extra,
    ...(condition ? { condition } : {}),
    ...(exception ? { exception } : {}),
  };
}
