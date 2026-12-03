// @effect-diagnostics nodeBuiltinImport:off - stable SHA-256 identifiers and atomic file names.
import * as DateTime from "effect/DateTime";
import * as NodeCrypto from "node:crypto";
import { VibeBossError, VibeBossMember, VibeBossConfig } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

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
export const error = (detail: string) => new VibeBossError({ detail });
const fileError = (cause: unknown) => new VibeBossError({ detail: "无法读写规则版本", cause });
export const atomic = Effect.fn("RulesVersions.atomic")(function* (file: string, data: string) {
  const fs = yield* FileSystem.FileSystem,
    path = yield* Path.Path;
  const tmp = file + "." + NodeCrypto.randomUUID() + ".tmp";
  yield* fs.makeDirectory(path.dirname(file), { recursive: true }).pipe(Effect.mapError(fileError));
  yield* fs.writeFileString(tmp, data, { mode: 0o600 }).pipe(
    Effect.andThen(fs.rename(tmp, file)),
    Effect.onError(() => fs.remove(tmp, { force: true }).pipe(Effect.ignore)),
    Effect.mapError(fileError),
  );
});
export const AppendSource = Schema.Struct({ threadId: Schema.String, text: Schema.String });
const Snapshot = Schema.Struct({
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
) {
  return {
    version: version(cfg),
    versions: yield* Effect.forEach(yield* ids(root), (name) =>
      Effect.gen(function* () {
        const id = name.slice(0, -5);
        const item = yield* loadSnapshot(root, id);
        return { id, at: item.at, ...(item.append ? { append: item.append } : {}) };
      }),
    ),
  };
});
export const snapshot = Effect.fn("RulesVersions.snapshot")(function* (
  root: string,
  cfg: VibeBossConfig,
  append?: typeof AppendSource.Type,
) {
  const fs = yield* FileSystem.FileSystem,
    path = yield* Path.Path,
    dir = path.join(root, "lead-history"),
    now = (yield* DateTime.now).epochMilliseconds;
  yield* atomic(
    path.join(dir, String(now).padStart(13, "0") + "-" + NodeCrypto.randomUUID() + ".json"),
    encodeJson({ at: DateTime.formatIso(DateTime.makeUnsafe(now)), ...fields(cfg), append }),
  );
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
