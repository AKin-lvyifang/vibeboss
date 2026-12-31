import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  bilingualIssue,
  itemPattern,
  maxBytes,
  mediaPath,
  publishable,
  safeName,
  sourceIssue,
  versionPattern,
  type Kind,
} from "@t3tools/shared/VibeBossCommunityRules";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { openMediaFile, streamMediaFile } from "../assets/MediaFile.ts";
import { makeIsServerInternalPath } from "../auth/serverInternalPaths.ts";
import { isWithinRoot } from "../workspace/KnownWorkspaces.ts";
import { SourceControlDrivers } from "../sourceControl/builtInDrivers.ts";
import * as McpClientInput from "../mcp/McpClientInput.ts";
import * as Feed from "./CommunityFeed.ts";

const github = SourceControlProviderKind.make("github");
const refuse = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const json = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const details = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.String,
      version: Schema.String,
      hosts: Schema.optionalKey(Schema.Array(Schema.String)),
      permissions: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({
            kind: Schema.String,
            hosts: Schema.optionalKey(Schema.Array(Schema.String)),
          }),
        ),
      ),
    }),
  ),
);
const digest = (bytes: Uint8Array) =>
  Effect.promise(async () =>
    Buffer.from(await crypto.subtle.digest("SHA-256", Uint8Array.from(bytes))).toString("hex"),
  );
const collect = Effect.fn("Community.collect")(function* (
  root: string,
  dir: string,
  kind: Kind,
  remove: boolean,
) {
  const path = yield* Path.Path,
    fs = yield* FileSystem.FileSystem,
    internal = yield* makeIsServerInternalPath;
  const invalid = () =>
    refuse(
      "请选择当前项目中的作品子目录。文件必须可读，不能有链接、私有目录、超过 50 MB 或超过 500 个文件。",
    );
  if (path.isAbsolute(dir) || dir.split(/[\\/]/u).includes("..")) return yield* invalid();
  const base = yield* fs.realPath(root).pipe(Effect.mapError(invalid)),
    folder = path.resolve(base, dir);
  if (base === folder || !isWithinRoot(path, folder, base)) return yield* invalid();
  const queue = [""],
    files = new Map<string, Uint8Array>();
  let total = 0,
    entries = 0;
  for (const rel of queue) {
    const here = path.join(folder, rel);
    if (
      (yield* internal(here)) ||
      (yield* fs.realPath(here).pipe(Effect.mapError(invalid))) !== here
    )
      return yield* invalid();
    for (const file of (yield* fs.readDirectory(here).pipe(Effect.mapError(invalid))).toSorted()) {
      if (!rel && file === ".git") continue;
      const name = rel ? rel + "/" + file : file,
        full = path.join(folder, name);
      if (
        ++entries > 500 ||
        !safeName(name) ||
        (yield* internal(full)) ||
        (yield* fs.realPath(full).pipe(Effect.mapError(invalid))) !== full
      )
        return yield* invalid();
      const info = yield* fs.stat(full).pipe(Effect.mapError(invalid));
      if (info.type === "Directory") {
        queue.push(name);
        continue;
      }
      if (!publishable(kind, name))
        return yield* refuse("作品目录含未列入公开范围的文件。请移走 " + name + " 后重试。");
      if (info.type !== "File") return yield* invalid();
      const opened = yield* openMediaFile(full).pipe(Effect.mapError(invalid));
      if (
        !opened ||
        opened.info.nlink !== 1n ||
        opened.info.size > BigInt(maxBytes - total) ||
        (yield* fs.realPath(full).pipe(Effect.mapError(invalid))) !== full
      )
        return yield* invalid();
      const stream = streamMediaFile(opened, 0n, BigInt(maxBytes - total + 1));
      if (!stream) return yield* invalid();
      const bytes = Buffer.concat(yield* Stream.runCollect(stream).pipe(Effect.mapError(invalid)));
      total += bytes.length;
      if (total > maxBytes) return yield* invalid();
      files.set(name, bytes);
    }
  }
  if (!remove) {
    const problem = bilingualIssue(kind, files);
    if (problem) return yield* refuse(problem.hint);
  }
  if ([...files.values()].some((bytes) => !bytes.length)) return yield* invalid();
  return files;
});
export const publish = Effect.fn("Community.publish")(function* (
  root: string,
  thread: string,
  input: { kind: Kind; dir: string; repoId?: number; remove?: boolean },
  recheck: Effect.Effect<boolean>,
) {
  const service = (yield* (yield* SourceControlDrivers).get(github))?.communityPublisher;
  if (!service) return yield* refuse("请在「设置 → 版本控制与 issue」登录 GitHub 后重试。");
  const viewer = yield* service.viewer.pipe(Effect.mapError(refuse));
  const kind = input.kind,
    remove = input.remove === true,
    files = yield* Effect.scoped(collect(root, input.dir, kind, remove));
  const file = kind === "skill" ? "market/listing.json" : "plugin.json";
  const meta = yield* details(Buffer.from(files.get(file) ?? []).toString("utf8")).pipe(
    Effect.mapError(() => refuse("请补齐 " + file + " 的 id 和 version。")),
  );
  if (
    !itemPattern.test(meta.id) ||
    !meta.id.startsWith(viewer.login.toLowerCase() + ".") ||
    !versionPattern.test(meta.version)
  )
    return yield* refuse(
      "编号请用 " + viewer.login.toLowerCase() + ".作品短名，版本请用 1.0.0 格式。",
    );
  const repository = "vibeboss-" + kind + "-" + meta.id.split(".")[1];
  const repo = viewer.login + "/" + repository;
  if (remove && !input.repoId) return yield* refuse("下架请提供原仓库编号。");
  const hashes = [];
  if (!remove) {
    const hosts =
      kind === "skill"
        ? (meta.hosts ?? [])
        : (meta.permissions?.find((p) => p.kind === "network")?.hosts ?? []);
    for (const [name, bytes] of files) {
      if (!mediaPath.test(name)) {
        const text = yield* Effect.try({
          try: () => new TextDecoder("utf8", { fatal: true }).decode(bytes),
          catch: () => refuse("请移除二进制文件 " + name),
        });
        const problem = sourceIssue(name, text, hosts);
        if (problem) return yield* refuse(name + " · " + problem.hint);
      }
      hashes.push([name, yield* digest(bytes)]);
    }
  }
  const state = yield* digest(
    new TextEncoder().encode(
      json([thread, viewer.id, repo, input.repoId, remove, kind, meta.version, hashes]),
    ),
  );
  const message = remove
    ? "从 GitHub 仓库 " + repo + " 移除社区标记？下次收录后停止新安装，仓库和已有安装保留。"
    : (input.repoId ? "更新公开仓库，默认分支将换成这批文件。" : "新建公开仓库。") +
      "GitHub 上任何人都能查看和下载 " +
      repo +
      " 的 v" +
      meta.version +
      "，包括源码、说明、图片和许可。文件如下。\n" +
      [...files.keys()].join("\n") +
      "\n添加 vibeboss-" +
      kind +
      " 标记后将自动送检。确认公开？";
  const approval = yield* McpClientInput.askApproval({ key: "community-publish", state, message });
  if (approval !== "accepted")
    return yield* refuse(
      approval === "asked"
        ? "等待用户确认。"
        : approval === "unavailable"
          ? "当前会话无法向用户确认，请使用支持确认的 VibeBoss 会话。"
          : "未取得本次公开授权，未发布。",
    );
  if (!(yield* recheck)) return yield* refuse("会话已变化，未发布。");
  const receipt = yield* service
    .publish({
      login: viewer.login,
      ownerId: viewer.id,
      repository,
      kind,
      version: meta.version,
      ...(input.repoId ? { repoId: input.repoId } : {}),
      files,
      remove,
    })
    .pipe(Effect.mapError(refuse));
  return {
    ...receipt,
    repository: repo,
    version: meta.version,
    text: remove ? "已移除标记，等待下架。" : "已发布到 GitHub，等待社区检查。",
  };
});
export const result = Effect.fn("Community.result")(function* (input: {
  kind: Kind;
  repoId: number;
  version: string;
}) {
  const load = yield* Feed.make;
  const feed = yield* load(input.kind).pipe(
    Effect.mapError(() => refuse("检查结果暂时不可用，请稍后重试。")),
  );
  if (!feed) return yield* refuse("社区检查服务尚未启用。");
  const found = feed.catalog.results.find(
    (r) => r.repoId === input.repoId && r.version === input.version,
  );
  const listed = feed.catalog.items.find((r) => r.repoId === input.repoId);
  return {
    text: json({
      ...(found ?? { status: "undiscovered", checkedAt: feed.catalog.checkedAt }),
      listedVersion: listed?.version ?? null,
    }),
  };
});
