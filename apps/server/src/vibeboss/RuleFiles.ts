// oxlint-disable effecttsgo/node-builtin-import -- content revisions and unique backup paths
import * as NodeCrypto from "node:crypto";
import {
  type RuleTarget,
  type VibeBossRuleFile,
  type OverwriteFileInput,
} from "@t3tools/contracts/vibeboss";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { resolveAntigravityUserHome } from "../provider/Drivers/AntigravitySkills.ts";
import { resolveClaudeHomePath } from "../provider/Drivers/ClaudeHome.ts";
import * as Targets from "./RuleTargets.ts";
import * as Versions from "./RulesVersions.ts";

interface Paths {
  readonly dir: string;
  readonly backupsDir: string;
  readonly previewOnly: boolean;
  readonly real: Record<Targets.FileTargetId, string>;
  readonly target: (id: Targets.FileTargetId) => string;
}

const hash = (value: string) => NodeCrypto.createHash("sha256").update(value).digest("hex");
const fingerprints = Schema.fromJsonString(Schema.Record(Schema.String, Schema.String));
const decode = Schema.decodeUnknownOption(fingerprints);
const encode = Schema.encodeSync(fingerprints);
const read = Effect.fn("RuleFiles.read")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs
    .readFileString(file)
    .pipe(
      Effect.catch((e) =>
        e.reason._tag === "NotFound"
          ? Effect.succeed(null)
          : Effect.fail(Versions.error(`读取 ${file} 失败`)),
      ),
    );
});

const canonical = Effect.fn("RuleFiles.canonical")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const real = yield* fs
    .realPath(file)
    .pipe(
      Effect.catch((e) =>
        e.reason._tag === "NotFound"
          ? Effect.succeed(null)
          : Effect.fail(Versions.error(`解析 ${file} 失败`)),
      ),
    );
  if (real) return real;
  const link = yield* fs.readLink(file).pipe(Effect.orElseSucceed(() => null));
  // A dangling symlink must never be replaced by an atomic rename.
  if (link !== null) return yield* Versions.error(`规则文件链接失效：${file}`);
  // Resolve the nearest existing parent even before the agent home has been created.
  let parent = path.dirname(file);
  while (true) {
    const dir = yield* fs
      .realPath(parent)
      .pipe(
        Effect.catch((e) =>
          e.reason._tag === "NotFound"
            ? Effect.succeed(null)
            : Effect.fail(Versions.error(`解析 ${parent} 失败`)),
        ),
      );
    if (dir) return path.join(dir, path.relative(parent, file));
    if (parent === path.dirname(parent)) return file;
    parent = path.dirname(parent);
  }
});

const location = Effect.fn("RuleFiles.location")(function* (
  paths: Paths,
  id: Targets.FileTargetId,
  instance: Targets.RuleInstance | undefined,
) {
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const env = yield* mergeProviderInstanceEnvironment(instance?.environment);
  const config = instance?.config;
  const homePath =
    config &&
    typeof config === "object" &&
    "homePath" in config &&
    typeof config.homePath === "string"
      ? config.homePath.trim()
      : "";
  const shadow =
    config &&
    typeof config === "object" &&
    "shadowHomePath" in config &&
    typeof config.shadowHomePath === "string"
      ? config.shadowHomePath.trim()
      : "";
  const dir =
    id === "claude"
      ? yield* resolveClaudeHomePath({ homePath }, env)
      : id === "codex"
        ? expandHomePath(
            shadow || homePath || env.CODEX_HOME?.trim() || path.dirname(paths.real.codex),
            home,
          )
        : id === "agy"
          ? path.join(resolveAntigravityUserHome(yield* HostProcess.Platform, env, home), ".gemini")
          : env.HERMES_HOME?.trim() || path.join(env.HOME || home, ".hermes");
  return path.resolve(dir, path.basename(paths.real[id]));
});

export const scan = Effect.fn("RuleFiles.scan")(function* (
  paths: Paths,
  targets: readonly RuleTarget[],
  render: (target: RuleTarget) => string,
  instances: Readonly<Record<string, Targets.RuleInstance>> | undefined,
) {
  const path = yield* Path.Path;
  const index = path.join(paths.dir, "rule-files.json");
  const parsed = decode((yield* read(index)) ?? "{}");
  const known: Record<string, string> = parsed._tag === "Some" ? { ...parsed.value } : {};
  const files = new Map<string, VibeBossRuleFile>();
  const destinations = new Map<string, string>();
  for (const target of targets.filter(Targets.isFileTarget)) {
    for (const instanceId of target.providerInstanceIds) {
      const agentPath = yield* location(paths, target.id, instances?.[instanceId]);
      const source = !paths.previewOnly
        ? agentPath
        : agentPath === paths.real[target.id]
          ? paths.target(target.id)
          : path.join(paths.dir, "preview", target.id, hash(agentPath), path.basename(agentPath));
      const resolved = yield* Effect.result(canonical(source));
      const file = resolved._tag === "Success" ? resolved.success : source;
      const fileId = hash(file);
      const previous = files.get(fileId);
      if (previous) {
        files.set(fileId, {
          ...previous,
          providerInstanceIds: [...previous.providerInstanceIds, instanceId],
        });
        continue;
      }
      destinations.set(fileId, file);
      const data = yield* Effect.result(read(file));
      const current = data._tag === "Success" ? data.success : null;
      const generated = render(target);
      const failed = data._tag === "Failure" || resolved._tag === "Failure";
      const inSync = !failed && current === generated;
      const fileVersion = hash(fileId + (current === null ? "-missing" : "-file-" + current));
      const external = current !== null && known[fileId] !== fileVersion;
      files.set(fileId, {
        fileId,
        fileVersion,
        status: failed ? "error" : inSync ? "synced" : external ? "external" : "outdated",
        targetId: target.id,
        label: target.label,
        driver: target.driver,
        providerInstanceIds: [instanceId],
        agentPath,
        path: source,
        isLead: target.isLead,
        exists: current !== null,
        current: current ?? "",
        generated,
        inSync,
      });
    }
  }
  return { files: [...files.values()], destinations, known, index };
});

type Scan = Effect.Success<ReturnType<typeof scan>>;
export const write = Effect.fn("RuleFiles.write")(function* (
  paths: Paths,
  scan: Scan,
  allowPartial: boolean,
  overwrite?: OverwriteFileInput,
) {
  const path = yield* Path.Path;
  const { files, known, index, destinations } = scan;
  const pendingFiles: string[] = [],
    externalFiles: string[] = [],
    backups: string[] = [];
  const backupDir = path.join(paths.backupsDir, NodeCrypto.randomUUID());
  let dirty = false;
  if (
    overwrite &&
    !files.some(
      (f) =>
        f.fileId === overwrite.fileId &&
        f.fileVersion === overwrite.expectedFileVersion &&
        f.status === "external",
    )
  )
    return yield* Versions.error("文件已变化，请刷新后再决定是否覆盖。");
  for (const entry of files) {
    if (overwrite && entry.fileId !== overwrite.fileId) continue;
    const sync = Effect.gen(function* () {
      const { fileId, generated, current } = entry;
      const file = destinations.get(fileId)!;
      if (entry.status === "error") return yield* Versions.error(`读取规则文件失败：${file}`);
      if (entry.status === "external" && !overwrite) {
        externalFiles.push(entry.path);
        return;
      }
      if (!entry.inSync) {
        const backup = path.join(backupDir, `${entry.targetId}-${fileId}-${path.basename(file)}`);
        if (entry.exists) yield* Versions.atomic(backup, current);
        if (
          (yield* canonical(entry.path)) !== file ||
          (yield* read(file)) !== (entry.exists ? current : null)
        ) {
          if (overwrite) return yield* Versions.error("文件已变化，请刷新后再决定是否覆盖。");
          externalFiles.push(entry.path);
          return;
        }
        yield* Versions.atomic(file, generated);
        if (entry.exists) backups.push(backup);
      }
      const version = hash(fileId + "-file-" + generated);
      if (known[fileId] !== version) {
        known[fileId] = version;
        dirty = true;
      }
    });
    if (overwrite) yield* sync;
    else if ((yield* Effect.result(sync))._tag === "Failure") pendingFiles.push(entry.path);
  }
  if (dirty) yield* Versions.atomic(index, encode(known));
  if (!allowPartial && pendingFiles.length)
    return yield* Versions.error(`写入规则文件失败：${pendingFiles.join("、")}`);
  return { backups, pendingFiles, externalFiles };
});
