// @effect-diagnostics nodeBuiltinImport:off - stable per-thread identifiers.
import * as NodeCrypto from "node:crypto";
import { diffLines } from "diff";
import { VibeBossMember } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { boundDynamicValue } from "../orchestration-v2/WireProjection.ts";
import * as Rules from "./VibeBoss.ts";
import * as Versions from "./RulesVersions.ts";

// Both kinds replace the same per-thread slot, including sessions originally created by the guide.
export const guideFile = Effect.fn("RulesGuide.file")(function* (id: string) {
  const paths = yield* Rules.resolvePaths;
  return (yield* Path.Path).join(
    paths.dir,
    "rules-guide",
    NodeCrypto.createHash("sha256").update(id).digest("hex") + ".json",
  );
});

export const Proposal = Schema.Struct({
  draftId: Schema.String,
  baseVersion: Schema.String,
  leadRules: Schema.String,
  members: Schema.Array(VibeBossMember),
});
const Session = Schema.Struct({
  baseVersion: Schema.optionalKey(Schema.String),
  rulesRevision: Schema.optionalKey(Schema.String),
  draft: Schema.optionalKey(
    Schema.Struct({
      ...Proposal.fields,
      revision: Schema.optionalKey(Schema.String),
      appliedVersion: Schema.optionalKey(Schema.String),
      applying: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  memory: Schema.optionalKey(
    Schema.Struct({
      draftId: Schema.String,
      before: Schema.String,
      after: Schema.String,
      source: Schema.String,
      epoch: Schema.String,
      status: Schema.Literals(["pending", "applying", "saved"]),
    }),
  ),
});
const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.NullOr(Session)));
const encode = Schema.encodeSync(Schema.fromJsonString(Session));
export const read = Effect.fn("RuleDrafts.read")(
  function* (id: string) {
    const file = yield* guideFile(id),
      fs = yield* FileSystem.FileSystem;
    if (!(yield* fs.exists(file))) return {} as typeof Session.Type;
    return (yield* decode(yield* fs.readFileString(file))) ?? {};
  },
  Effect.mapError(() => Versions.error("无法读取会话草稿。")),
);
export const save = Effect.fn("RuleDrafts.save")(function* (
  id: string,
  session: typeof Session.Type,
) {
  yield* Versions.atomic(yield* guideFile(id), encode(session));
});
// A truncated tool detail cannot show a confirmation card. Replace the previous slot
// even in that case, but keep only the thread's read version so neither ID can be spent.
export const stage = (
  id: string,
  session: typeof Session.Type,
  card: { readonly draftId: string; readonly changes: string; readonly status?: "pending" },
) => {
  if (boundDynamicValue(card) === card) return save(id, session);
  const { draft: _rules, memory: _memory, ...readVersion } = session;
  return save(id, readVersion);
};
export function textChanges(before: string, after: string) {
  return diffLines(before, after)
    .filter((part) => part.added || part.removed)
    .flatMap((part) =>
      part.value
        .replace(/\n$/, "")
        .split("\n")
        .map((line) => (part.added ? "+ " : "- ") + line),
    )
    .join("\n");
}
export function roster(team: ReadonlyArray<VibeBossMember>) {
  return team
    .map(
      (m) =>
        `@${m.name} [${m.id}] · ${m.providerInstanceId} · model=${m.model} · effort=${m.effort} · speed=${m.speed ?? "standard"} · ${m.note}`,
    )
    .join("\n");
}
