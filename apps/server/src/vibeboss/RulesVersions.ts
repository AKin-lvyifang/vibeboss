// oxlint-disable effecttsgo/node-builtin-import -- stable SHA-256 identifiers and atomic file names.
import { VibeBossConfig, VibeBossError, VibeBossMember } from "@t3tools/contracts/vibeboss";
import {
  RulesHistoryKind,
  type RulesHistoryEntry,
  type RulesHistoryInput,
} from "@t3tools/contracts/vibebossHistory";
import type { SyncError } from "@t3tools/contracts/vibebossSync";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as NodeCrypto from "node:crypto";
import { historyChanges, roster } from "./HistoryChanges.ts";

export const serialized = Semaphore.makeUnsafe(1).withPermits(1);
export const fields = (config: Pick<VibeBossConfig, "leadRules" | "members">) => ({
  leadRules: config.leadRules,
  members: config.members,
});
export const version = (config: Pick<VibeBossConfig, "leadRules" | "members">) =>
  NodeCrypto.createHash("sha256")
    .update(encodeJson(fields(config)))
    .digest("hex");
const encodeConfig = Schema.encodeSync(Schema.fromJsonString(VibeBossConfig));
export const configVersion = (cfg: VibeBossConfig) =>
  NodeCrypto.createHash("sha256").update(encodeConfig(cfg)).digest("hex");
export const restoreRevision = (expectedRevision: string, entryId: string) =>
  NodeCrypto.createHash("sha256")
    .update(expectedRevision)
    .update("\0")
    .update(entryId)
    .digest("hex");

export const error = (detail: string) => new VibeBossError({ detail });
const fileError = (cause: unknown) => new VibeBossError({ detail: "无法读写规则版本", cause });
export type BeforeRename = (
  tmp: string,
) => Effect.Effect<void, PlatformError.PlatformError | SyncError>;
export const atomic = Effect.fn("RulesVersions.atomic")(function* (
  file: string,
  data: string,
  beforeRename?: BeforeRename,
) {
  const fs = yield* FileSystem.FileSystem,
    path = yield* Path.Path;
  const tmp = file + "." + NodeCrypto.randomUUID() + ".tmp";
  yield* fs.makeDirectory(path.dirname(file), { recursive: true }).pipe(Effect.mapError(fileError));
  yield* fs.writeFileString(tmp, data, { mode: 0o600 }).pipe(
    Effect.andThen(() => beforeRename?.(tmp) ?? Effect.void),
    Effect.andThen(fs.rename(tmp, file)),
    Effect.onError(() => fs.remove(tmp, { force: true }).pipe(Effect.ignore)),
    Effect.mapError(fileError),
  );
});
export const AppendSource = Schema.Struct({ threadId: Schema.String, text: Schema.String });
export type RuleSource = {
  readonly kind: typeof RulesHistoryKind.Type;
  readonly restoredFromVersionId?: string;
  readonly threadId?: string;
  readonly append?: typeof AppendSource.Type;
};
const Snapshot = Schema.Struct({
  kind: Schema.optionalKey(RulesHistoryKind),
  restoredFromVersionId: Schema.optionalKey(Schema.String),
  threadId: Schema.optionalKey(Schema.String),
  append: Schema.optionalKey(AppendSource),
  at: Schema.String,
  leadRules: Schema.String,
  members: Schema.Array(VibeBossMember),
});
const ids = Effect.fn("RulesVersions.ids")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem,
    path = yield* Path.Path,
    dir = path.join(root, "lead-history");
  if (!(yield* fs.exists(dir).pipe(Effect.mapError(fileError)))) return [];
  return (yield* fs.readDirectory(dir).pipe(Effect.mapError(fileError)))
    .filter((x) => /^\d{13}-[\da-f-]{36}\.json$/.test(x))
    .sort()
    .reverse();
});
export const history = Effect.fn("RulesVersions.history")(function* (
  root: string,
  cfg: VibeBossConfig,
  input: typeof RulesHistoryInput.Type = {},
) {
  const snapshots = yield* Effect.forEach(yield* ids(root), (name) =>
    Effect.gen(function* () {
      const id = name.slice(0, -5);
      return { id, ...(yield* loadSnapshot(root, id)) };
    }),
  );
  const target = snapshots.find((item) => item.id === input.previewVersionId);
  if (input.previewVersionId && !target) return yield* error("找不到这一版规则。");
  const entries: Array<typeof RulesHistoryEntry.Type> = [];
  if (input.includeChanges) {
    for (const [index, before] of snapshots.entries()) {
      const next = snapshots[index - 1];
      const after = next ?? cfg;
      const threadId = before.threadId ?? before.append?.threadId;
      entries.push({
        id: before.id,
        at: before.at,
        kind: before.kind ?? (before.append ? "append" : "unknown"),
        ...(threadId ? { threadId } : {}),
        ...(before.restoredFromVersionId
          ? { restoredFromVersionId: before.restoredFromVersionId }
          : {}),
        restoreVersionId: next?.id ?? null,
        ...historyChanges(before.leadRules, after.leadRules),
        membersChanged: encodeJson(before.members) !== encodeJson(after.members),
      });
    }
    const oldest = snapshots.at(-1);
    if (oldest)
      entries.push({
        id: "baseline:" + oldest.id,
        at: oldest.at,
        kind: "unknown",
        isBaseline: true,
        restoreVersionId: oldest.id,
        added: [],
        removed: [],
        addedCount: 0,
        removedCount: 0,
        membersChanged: false,
      });
  }
  return {
    version: version(cfg),
    versions: snapshots.map(({ id, at, append }) => ({ id, at, ...(append ? { append } : {}) })),
    ...(input.includeChanges ? { entries } : {}),
    ...(target
      ? {
          restorePreview: {
            ...historyChanges(cfg.leadRules, target.leadRules),
            memberChanges: historyChanges(roster(cfg.members), roster(target.members)),
          },
        }
      : {}),
  };
});
export const saveWithSnapshot = Effect.fn("RulesVersions.saveWithSnapshot")(function* (
  root: string,
  cfg: VibeBossConfig,
  source: RuleSource,
  save: Effect.Effect<void, VibeBossError, FileSystem.FileSystem | Path.Path>,
) {
  const fs = yield* FileSystem.FileSystem,
    path = yield* Path.Path,
    dir = path.join(root, "lead-history"),
    now = (yield* DateTime.now).epochMilliseconds;
  const latest = (yield* ids(root))[0];
  const sequence = Math.max(now, Number(latest?.slice(0, 13) ?? 0) + 1);
  const file = path.join(
    dir,
    String(sequence).padStart(13, "0") + "-" + NodeCrypto.randomUUID() + ".json",
  );
  yield* atomic(
    file,
    encodeJson({ at: DateTime.formatIso(DateTime.makeUnsafe(now)), ...fields(cfg), ...source }),
  );
  yield* save.pipe(Effect.onError(() => fs.remove(file).pipe(Effect.orDie)));
  for (const name of (yield* ids(root)).slice(20))
    yield* fs.remove(path.join(dir, name)).pipe(Effect.mapError(fileError));
});
const loadSnapshot = Effect.fn("RulesVersions.load")(function* (root: string, id: string) {
  const fs = yield* FileSystem.FileSystem,
    path = yield* Path.Path;
  return yield* fs
    .readFileString(path.join(root, "lead-history", id + ".json"))
    .pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Snapshot))),
      Effect.mapError(fileError),
    );
});
export const readSnapshot = Effect.fn("RulesVersions.read")(function* (root: string, id: string) {
  if (!(yield* ids(root)).includes(id + ".json")) return yield* error("找不到这一版规则。");
  return yield* loadSnapshot(root, id);
});
export const onChange = new Map<string, (config: VibeBossConfig) => void>();

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
