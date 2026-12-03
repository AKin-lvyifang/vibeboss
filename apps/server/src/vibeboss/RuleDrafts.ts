// @effect-diagnostics nodeBuiltinImport:off - stable per-thread identifiers.
import * as NodeCrypto from "node:crypto";
import { diffLines } from "diff";
import { VibeBossMember, rulesDraftConfirmation } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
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
  draft: Schema.optionalKey(
    Schema.Struct({
      ...Proposal.fields,
      at: Schema.Number,
      appliedVersion: Schema.optionalKey(Schema.String),
      applying: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  memory: Schema.optionalKey(
    Schema.Struct({
      draftId: Schema.String,
      at: Schema.Number,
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
// Invalidate outstanding memory drafts even when the user switches back to manual later.
const epochFile = Effect.gen(function* () {
  return (yield* Path.Path).join((yield* Rules.resolvePaths).dir, "personal-memory-mode-id");
});
export const modeEpoch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem,
    file = yield* epochFile;
  return (yield* fs.exists(file)) ? yield* fs.readFileString(file) : "";
}).pipe(Effect.mapError(() => Versions.error("无法读取个人记忆模式。")));
export const invalidateMemory = Effect.gen(function* () {
  yield* Versions.atomic(yield* epochFile, NodeCrypto.randomUUID());
});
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
export type Messages = ReadonlyArray<{
  role: string;
  createdBy?: string;
  scheduledTaskId?: string | undefined;
  senderThreadId?: string | undefined;
  linkedSender?: unknown;
  context?: { guest?: unknown } | undefined;
  text: string;
  createdAt: { epochMilliseconds: number };
}>;

export const confirmation = Effect.fn("RuleDrafts.confirmation")(function* (
  messages: Messages,
  id: string,
  at: number,
) {
  const user = messages.findLast((m) => m.role === "user");
  if (
    !user ||
    user.createdBy !== "user" ||
    user.scheduledTaskId ||
    user.senderThreadId ||
    user.linkedSender ||
    user.context?.guest ||
    user.text.trim() !== rulesDraftConfirmation(id) ||
    user.createdAt.epochMilliseconds <= at
  )
    return yield* Versions.error("请先展示草稿，再等用户确认这份草稿。");
});
