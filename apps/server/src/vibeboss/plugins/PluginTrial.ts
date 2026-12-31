import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import { PluginManifest, type PluginListing } from "@t3tools/contracts/vibebossPlugins";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";
import * as Stream from "effect/Stream";
import * as Hex from "effect/encoding/Hex";
import * as NodeVM from "node:vm";
import { openMediaFile, streamMediaFile } from "../../assets/MediaFile.ts";
import { makeIsServerInternalPath } from "../../auth/serverInternalPaths.ts";
import { isWithinRoot } from "../../workspace/KnownWorkspaces.ts";
import {
  maxBytes,
  pluginFileLimits as limits,
  pluginFiles as fileNames,
} from "@t3tools/shared/VibeBossCommunityRules";
import { manifestProblem, type Files } from "./PluginPackages.ts";

export class TrialError extends Schema.TaggedError<TrialError>()("PluginTrialError", {
  file: Schema.String,
  field: Schema.String,
  hint: Schema.String,
}) {}
const problem = (file: string, field: string, hint: string) =>
  new TrialError({ file, field, hint });
const explain = SchemaIssue.makeFormatterStandardSchemaV1();
const parseManifest = Schema.decodeEffect(Schema.fromJsonString(PluginManifest));
const digest = Effect.fn("PluginTrial.digest")(function* (text: string) {
  const bytes = yield* Effect.tryPromise({
    try: () => crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)),
    catch: () => problem("plugin.json", "id", "无法生成本机编号，请重新试装。"),
  });
  return Hex.encode(new Uint8Array(bytes));
});
const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
export const readTrial = Effect.fn("PluginTrial.read")(function* (
  projectId: ProjectId,
  root: string,
  dir: string,
) {
  const fs = yield* FileSystem.FileSystem,
    path = yield* Path.Path;
  const internal = yield* makeIsServerInternalPath;
  const invalidDir = () =>
    problem("dir", "dir", "请选择当前项目内真实存在的插件文件夹，使用相对路径，不要使用链接。");
  if (path.isAbsolute(dir) || dir.split(/[\\/]/u).includes("..")) return yield* invalidDir();
  const base = yield* fs.realPath(root).pipe(Effect.mapError(invalidDir));
  const folder = path.resolve(base, dir);
  if (
    !isWithinRoot(path, folder, base) ||
    folder !== (yield* fs.realPath(folder).pipe(Effect.mapError(invalidDir)))
  )
    return yield* invalidDir();
  const files = {} as Files;
  let bytes = 0;
  for (const name of fileNames) {
    const file = path.join(folder, name);
    const missing = () => problem(name, "", "请补齐可读取的普通 UTF-8 文件，不要使用链接。");
    const invalid = () => problem(name, "", "文件内容不能为空。");
    const tooLarge = (size: bigint) =>
      problem(
        name,
        "",
        size > BigInt(maxBytes - bytes)
          ? "插件页面和整个插件均不能超过 50 MB。请精简内容后再试。"
          : name === "tools.js"
            ? "工具代码不能超过 5 MB。"
            : "文件不能超过 64 KB。",
      );
    if (
      (yield* internal(file)) ||
      (yield* fs.realPath(file).pipe(Effect.mapError(missing))) !== file
    )
      return yield* missing();
    const opened = yield* openMediaFile(file).pipe(Effect.mapError(missing));
    if (
      !opened ||
      opened.info.nlink !== 1n ||
      (yield* fs.realPath(file).pipe(Effect.mapError(missing))) !== file
    )
      return yield* missing();
    const max = BigInt(Math.min(limits[name], maxBytes - bytes));
    if (opened.info.size > max) return yield* tooLarge(opened.info.size);
    if (!opened.info.size) return yield* invalid();
    const stream = streamMediaFile(opened, 0n, max + 1n);
    if (!stream) return yield* missing();
    const body = Buffer.concat(yield* Stream.runCollect(stream).pipe(Effect.mapError(missing)));
    if (body.length > max) return yield* tooLarge(BigInt(body.length));
    bytes += body.length;
    const text = yield* Effect.try({
      try: () => new TextDecoder("utf-8", { fatal: true }).decode(body),
      catch: missing,
    });
    if (!text.trim()) return yield* invalid();
    files[name] = text;
  }
  const manifest = yield* parseManifest(files["plugin.json"], { onExcessProperty: "error" }).pipe(
    Effect.mapError((error) => {
      const field = explain(error.issue).issues[0]?.path?.map(String).join(".").slice(0, 120) ?? "";
      return problem(
        "plugin.json",
        field,
        field
          ? "请按写法示例补齐该字段并核对值的类型和范围。"
          : "请检查 JSON 的引号、逗号和大括号。",
      );
    }),
  );
  const issue = manifestProblem(manifest);
  if (issue) return yield* problem("plugin.json", issue.field, issue.hint);
  const syntax = () =>
    problem(
      "tools.js",
      "run",
      "请提供可独立解析的 function run(name, input, api)，不要使用 import 或 export。",
    );
  yield* Effect.try({ try: () => new NodeVM.Script(files["tools.js"]), catch: syntax });
  if (!/\bfunction\s+run\s*\(/u.test(files["tools.js"])) return yield* syntax();
  const key = yield* digest(encode([projectId, path.relative(base, folder), manifest.id]));
  const plugin: PluginListing = {
    ...manifest,
    id: "trial." + key,
    digest: yield* digest(encode(files)),
    bytes,
    author: "Local",
    label: "trial",
    detail: manifest.summary,
    source: "local",
    license: "Local",
    updatedAt: DateTime.formatIso(yield* DateTime.now).slice(0, 10),
    screenshots: [],
  };
  return { plugin, files };
}, Effect.scoped);
