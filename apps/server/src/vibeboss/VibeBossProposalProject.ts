import { VibeBossError } from "@t3tools/contracts/vibeboss";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Projects from "../project/ProjectService.ts";
import * as Memory from "./ProjectMemory.ts";
import * as Versions from "./RulesVersions.ts";
import * as Files from "./VibeBossProposalFile.ts";
import { ProposalWriteIncomplete } from "./VibeBossProposalRecoveryError.ts";
import type { Delta, Origin } from "./VibeBossProposalTargets.ts";

const isError = Schema.is(VibeBossError);
const resolve = Effect.fn("MemoryProposal.projectPath")(function* (
  origin: Origin,
  relative: string,
) {
  const known = Memory.classifyPath(relative);
  if (
    typeof known === "string" ||
    known.path !== relative ||
    (known.kind !== "spec" && known.kind !== "decisions")
  )
    return yield* Versions.error("项目记忆只接受 spec 下的 Markdown 文件和 decisions.md。");
  const project = yield* (yield* Projects.ProjectService).getById(origin.projectId);
  if (project._tag === "None") return yield* Versions.error("找不到来源项目。");
  const fs = yield* FileSystem.FileSystem,
    path = yield* Path.Path;
  const root = project.value.workspaceRoot,
    realRoot = yield* fs.realPath(root);
  const base = path.join(realRoot, Memory.MEMORY_FOLDER);
  if (!(yield* fs.exists(base))) return yield* Versions.error("请先在项目记忆面板建立项目记忆。");
  const file = path.join(base, relative);
  // lstat includes dangling links, which must not be interpreted as a missing destination.
  for (let parent = file; ; parent = path.dirname(parent)) {
    const info = yield* fs.lstat(parent).pipe(
      Effect.catchIf(
        (e) => e.reason._tag === "NotFound",
        () => Effect.succeed(null),
      ),
    );
    if (info && (info.type === "SymbolicLink" || (yield* fs.realPath(parent)) !== parent))
      return yield* Versions.error("项目记忆的真实路径已经改变。");
    if (parent === base) break;
  }
  const before = (yield* fs.exists(file)) ? yield* Files.readRegistered(file) : null;
  return { root, file, before };
});
export const plan = Effect.fn("MemoryProposal.projectPlan")(function* (
  origin: Origin,
  relative: string,
  text: string,
  section?: string,
) {
  const { before, file } = yield* resolve(origin, relative);
  const after = yield* Effect.try({
    try: () =>
      Files.appendMarkdown(before ?? "", text, relative === "decisions.md" ? undefined : section),
    catch: (e) => Versions.error(String(e)),
  });
  if (relative !== "decisions.md" && Buffer.byteLength(after) > 65536)
    return yield* Versions.error(
      `规范共 ${Buffer.byteLength(after)} 字节，上限 65536 字节。请拆分后重试。`,
    );
  return { before: before ?? "", after, path: file, absent: before === null };
});
export const apply = Effect.fn("MemoryProposal.projectApply")(
  function* (origin: Origin, relative: string, d: Delta, reverse: boolean, resume: boolean) {
    const { root, file, before } = yield* resolve(origin, relative);
    if (file !== d.path || !d.token) return yield* Versions.error("项目落点已改变。");
    const log = yield* Memory.readLog(root),
      entry = log.find((e) => e.id === d.token);
    if (reverse && !entry) return yield* Versions.error("找不到这次写入的项目日志。");
    const original = d.absent ? null : d.before;
    const expected = reverse ? d.after : original,
      next = reverse ? original : d.after;
    if (before !== expected && !(resume && before === next))
      return yield* Versions.error("目标之后又改过，请先撤销后一次写入。");
    if (reverse && entry?.undone && !resume) return yield* Versions.error("该项目日志已被撤销。");
    if (before !== next) {
      if (next === null) yield* (yield* FileSystem.FileSystem).remove(file);
      else if (before !== null) yield* Files.replaceRegistered(file, before, next);
      else yield* Versions.atomic(file, next);
    }
    yield* Effect.gen(function* () {
      if (reverse)
        yield* Memory.writeLog(
          root,
          log.map((e) => (e.id === d.token ? { ...e, undone: true } : e)),
        );
      else if (!entry)
        yield* Memory.writeLog(root, [
          ...log,
          {
            id: d.token!,
            at: DateTime.formatIso(yield* DateTime.now),
            author: "agent",
            summary: relative,
            source: origin.title,
            changes: [{ path: relative, before: original, afterHash: Memory.hashOf(d.after) }],
            undone: false,
          },
        ]);
      yield* Memory.markWritten(root, origin.threadId);
    }).pipe(Effect.mapError((cause) => new ProposalWriteIncomplete({ cause })));
  },
  Memory.serialized,
  Effect.mapError((e) =>
    isError(e) || e._tag === "ProposalWriteIncomplete" ? e : Versions.error("项目记忆读写失败。"),
  ),
);
