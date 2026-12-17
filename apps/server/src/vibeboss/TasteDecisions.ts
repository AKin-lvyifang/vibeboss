import { TasteFields, type TasteEntry, isTasteScene } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { type Change, sameSource } from "./TasteChanges.ts";
import { suggestion } from "./TasteLinks.ts";

const short = (limit: number) => Schema.Trim.check(Schema.isNonEmpty(), Schema.isMaxLength(limit));
const quote = short(300);
const extractedFields = TasteFields.mapFields(({ scene: _scene, ...fields }) => fields);
const generated = {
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
export const readResult = Schema.decodeEffect(Schema.fromJsonString(Result));
export type Decision = typeof Result.Type;

const permanent =
  /以后|今后|一律|长期|从现在起|往后|从今|始终|永久|默认|永远|今後|always|from now on|going forward|henceforth|permanently|no longer/iu;
const narrow =
  /仅限|只在|仅在|只有|仅当|除非|例外|除外|除了|但凡|仅适用|只针对|如果|当.+时|unless|except|\bonly\b|\bwhen\b/iu;
const reversal =
  /取消|废除|作废|废止|反过来|改成|改为|改用|不再|不要再|允许|禁止|别再|都用|统一用|不允许|instead|replace|stop|no longer|reverse|allow|never|cancel|abolish/iu;
const tentative =
  /[?？]|这次|这回|这张|本次|暂时|临时|先用|先试|考虑一下|还没定|举例|例如|引用如下|原文如下|这一次|this time|just for|for now|one.off|for example|temporarily/iu;
export function bypassScreen(text: string) {
  return (
    permanent.test(text) ||
    narrow.test(text) ||
    reversal.test(text) ||
    /改口|补充|特例|例外|豁免|除.*外|exception/iu.test(text)
  );
}

function explicitReversal(
  user: string,
  decision: Extract<Decision, { kind: "supersede" }>,
  old: TasteEntry,
) {
  const { subject, quote: exact, fields } = decision;
  if (
    !subject ||
    [...subject].length < 2 ||
    !exact.includes(subject) ||
    ![old.title, old.want, old.avoid, old.recallWhen].some((text) => text.includes(subject))
  )
    return false;
  if (
    fields.scene !== old.scene ||
    fields.recallWhen !== old.recallWhen ||
    (fields.exception ?? "") !== (old.exception ?? "") ||
    (fields.avoid === old.avoid && fields.want === old.want)
  )
    return false;
  if (!permanent.test(exact) || !reversal.test(exact) || narrow.test(user) || tentative.test(user))
    return false;
  // A quoted instruction is evidence for neither evicting nor replacing a rule.
  if (
    /(^|\n)\s*>|```|<\w+[^>]*>|(?:原文|引用|示例|转述|他说|她说|粘贴)[：:]|[“「‘"](?:[^”」’"\n]*)(?:以后|今后|一律|from now on)/iu.test(
      user,
    )
  )
    return false;
  return !old.editedByUser || exact.includes(old.title);
}

// The model proposes a delta. Only ids and evidence from this extraction can authorize a write.
export function resolveChange(
  decision: Decision,
  user: string,
  sourceInfo: Omit<TasteEntry["sources"][number], "quote">,
  catalog: readonly TasteEntry[],
): Change | null {
  if (decision.kind === "skip" || !user.includes(decision.quote)) return null;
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
    ...("question" in decision && decision.question ? { question: decision.question } : {}),
    ...(related && related.length === proposed?.length ? { related } : {}),
  };
  if (decision.kind === "new" || decision.kind === "supersede") {
    const { scene } = decision.fields;
    if (!isTasteScene(scene) || tentative.test(user)) return null;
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
    if (!old || !explicitReversal(user, decision, old) || old.sources.some((s) => s.at > source.at))
      return null;
    return { kind: "supersede", id: old.id, expectedVersion: old.version, ...addition };
  }
  if (!old) return null;
  const target = { id: old.id, expectedVersion: old.version, source };
  if (decision.kind !== "merge") return { kind: "duplicate", ...target };
  if (tentative.test(user) || old.sources.some((s) => s.at > source.at)) return null;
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
