import { isResource, notes, type Exception } from "./reviewed.ts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import JSZip from "jszip";
import sharp from "sharp";
import { parse } from "yaml";
import { zipFiles } from "../skill-market/build.ts";
import { PluginManifest, PluginListing } from "@t3tools/contracts/vibebossPlugins";
import { MarketSkill, MarketText, MarketId } from "@t3tools/contracts/vibebossMarket";
import { manifestProblem } from "@t3tools/shared/VibeBossPluginManifest";
import {
  bilingualIssue,
  itemPattern,
  maxBytes,
  mediaPath,
  pluginFiles,
  pluginFileLimits,
  reservedName,
  safeName,
  sourceIssue,
  versionPattern,
  issue,
  type Issue,
  type Kind,
} from "@t3tools/shared/VibeBossCommunityRules";
import type { Entry } from "@t3tools/shared/VibeBossCommunityCatalog";

export interface Revision {
  kind: Kind;
  repo: string;
  ownerId: number;
  repoId: number;
  commit: string;
  date: string;
  version: string;
  verified?: Partial<Pick<MarketSkill, "name" | "author" | "agents" | "needs" | "examples">> & {
    id: string;
    folder: string;
    path: string;
    category: string;
    tags: readonly MarketText[];
    licenseDigest: string;
    exceptions?: readonly Exception[];
    hosts: readonly string[];
  };
}
export type Files = ReadonlyMap<string, Uint8Array>;
export type Scan = {
  virus: (files: Files) => Promise<string | null>;
  blocked: (packages: readonly Dependency[]) => Promise<boolean>;
};
export type Dependency = { ecosystem: "npm" | "PyPI"; name: string; version: string };
const dependency = Schema.Record(Schema.String, Schema.String);
const packageInfo = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      dependencies: Schema.optionalKey(dependency),
      devDependencies: Schema.optionalKey(dependency),
      optionalDependencies: Schema.optionalKey(dependency),
    }),
  ),
);
const decodePlugin = Schema.decodeSync(Schema.fromJsonString(PluginManifest), {
  onExcessProperty: "error",
});
const text = Schema.Struct({ zh: Schema.String, en: Schema.String });
const listing = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.String,
      version: Schema.String,
      category: MarketId,
      name: MarketText,
      summary: MarketText,
      tags: Schema.optionalKey(Schema.Array(MarketText)),
      examples: Schema.optionalKey(Schema.Array(MarketText)),
      needs: Schema.optionalKey(Schema.Array(MarketText)),
      hosts: Schema.optionalKey(Schema.Array(Schema.String)),
    }),
  ),
  { onExcessProperty: "error" },
);
const decodeHeaders = Schema.decodeUnknownSync(
  Schema.Struct({ name: Schema.NonEmptyString, description: Schema.NonEmptyString }),
);
const changes = Schema.decodeSync(Schema.fromJsonString(MarketText));
const captions = Schema.decodeSync(Schema.fromJsonString(Schema.Record(Schema.String, MarketText)));
const decodeText = Schema.decodeUnknownSync(text);
const decodeSkill = Schema.decodeUnknownSync(MarketSkill);
const decodeListing = Schema.decodeUnknownSync(PluginListing);
const plain = (s: string) => ({ zh: s, en: s });
const one = (s: string) => Buffer.from(s);
const pin = /^[a-f0-9]{40}$/u;
export function validRevision(rev: Revision) {
  return (
    /^[-\w]+\/[-\w.]+$/u.test(rev.repo) &&
    !rev.repo.endsWith("/..") &&
    !rev.repo.endsWith("/.") &&
    rev.ownerId > 0 &&
    rev.repoId > 0 &&
    pin.test(rev.commit) &&
    (rev.verified ? rev.version === rev.commit : versionPattern.test(rev.version))
  );
}
export class Rejected extends Schema.TaggedError<Rejected>()("CommunityRejected", {
  issue: Schema.Struct({
    code: Schema.String,
    path: Schema.String,
    hint: Schema.String,
    line: Schema.optionalKey(Schema.Number),
  }),
  retry: Schema.Boolean,
}) {}
const reject = (code: string, path: string, hint: string, retry = false) =>
  new Rejected({ issue: issue(code, path, hint), retry });
const deny = (problem: Issue) => new Rejected({ issue: problem, retry: false });
const parseFile = <A>(path: string, read: () => A) =>
  Effect.try({
    try: read,
    catch: () => reject("format", path, "请核对必填字段、类型和文件格式。"),
  });
function dependencies(file: string, body: string) {
  const list: Dependency[] = [];
  if (/(?:^|\/)package\.json$/u.test(file)) {
    const pkg = packageInfo(body);
    for (const group of [pkg.dependencies, pkg.devDependencies, pkg.optionalDependencies]) {
      for (const [name, version] of Object.entries(group ?? {}))
        list.push({ name, version, ecosystem: "npm" });
    }
  }
  if (/(?:^|\/)requirements(?:-[\w-]+)?\.txt$/u.test(file)) {
    for (const line of body
      .split(/\r?\n/u)
      .map((s) => s.split("#")[0]!.trim())
      .filter(Boolean)) {
      const match = /^([\w.-]+)\s*(==|>=)?\s*([\w.-]+)?$/u.exec(line);
      list.push({
        name: match?.[1] ?? "",
        version: match?.[2] === ">=" ? ">=" + match[3] : (match?.[3] ?? "latest"),
        ecosystem: "PyPI",
      });
    }
  }
  return list;
}
const digits = /^\d+\.\d+\.\d+(?:[-.][\w.-]+)?$/u;
export const inspect = Effect.fn("Community.inspect")(function* (
  files: Files,
  hosts: readonly string[],
  scan: Scan,
  exceptions: readonly Exception[] = [],
) {
  let size = 0;
  const seen = new Set<string>();
  for (const [path, bytes] of files) {
    const key = path.normalize("NFC").toLowerCase();
    if (!safeName(path) || seen.has(key))
      return yield* reject("path", "作品目录", "请移除链接、越界路径或重复文件。");
    if ((size += bytes.length) > maxBytes || seen.size >= 500)
      return yield* reject("size", path, "整个目录不能超过 50 MB 或 500 个文件。");
    seen.add(key);
  }
  const virus = yield* Effect.tryPromise({
    try: () => scan.virus(files),
    catch: () => reject("scanner", "", "病毒检查暂时不可用，稍后重试。", true),
  });
  if (virus !== null) return yield* reject("virus", virus, "病毒库命中，请移除此文件。");
  const missingApproval = exceptions.find((e) => !files.has(e.file));
  if (missingApproval)
    return yield* reject("changed", missingApproval.file, "已核对的文件缺失，请重新核对。");
  const deps: Dependency[] = [];
  for (const [path, bytes] of files) {
    if (/\.(?:mp4|mov|avi|webm|mkv)$/iu.test(path))
      return yield* reject("video", path, "请改用静态截图。");
    if (mediaPath.test(path) || isResource(path, bytes)) continue;
    const reviewed = exceptions.find((e) => e.file === path);
    if (reviewed) {
      const digest = yield* Effect.promise(async () =>
        Buffer.from(await crypto.subtle.digest("SHA-256", Uint8Array.from(bytes))).toString("hex"),
      );
      if (reviewed.sha256 !== digest)
        return yield* reject("changed", path, "已核对的文件有变化，需要重新核对。");
      if (reviewed.rule === "archive" && path.endsWith(".tar.gz")) continue;
    }
    if (
      /\.(?:zip|tar|gz|jar|rar|7z|exe|dll|dylib|class|wasm|so|bin|pyc|gpg|enc)$/iu.test(path) ||
      bytes.includes(0)
    )
      return yield* reject("opaque", path, "请只提交可阅读的源码。");
    const body = yield* Effect.try({
      try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      catch: () => reject("opaque", path, "请使用 UTF-8 源码。"),
    });
    const problem = sourceIssue(path, body, hosts, reviewed?.rule === "download");
    if (problem) return yield* deny(problem);
    const references = yield* parseFile(path, () => dependencies(path, body));
    if (
      references.some(
        (p) =>
          !(
            digits.test(p.version) ||
            (p.ecosystem === "PyPI" &&
              (p.version === "latest" || /^>=\d+(?:\.\d+){0,2}$/u.test(p.version)))
          ) || !/^[@\w./-]+$/u.test(p.name),
      )
    )
      return yield* reject("dependency", path, "请固定依赖的软件包和版本。");
    deps.push(...references);
  }
  if (
    deps.length &&
    (yield* Effect.tryPromise({
      try: () => scan.blocked(deps),
      catch: () => reject("scanner", "", "依赖检查暂时不可用，稍后重试。", true),
    }))
  )
    return yield* reject("dependency", "依赖清单", "依赖版本命中公开风险记录，请更换依赖或版本。");
});
const licenseType = (text: string) => {
  if (
    /Permission is hereby granted, free of charge/iu.test(text) &&
    /sublicense,? and\/or sell/iu.test(text) &&
    /THE SOFTWARE IS PROVIDED/iu.test(text)
  )
    return "MIT";
  if (/Apache License\s+Version 2\.0/iu.test(text) && /END OF TERMS AND CONDITIONS/u.test(text))
    return "Apache-2.0";
  return "";
};

// Sharp can report only the first frame of an APNG. Its acTL chunk precedes IDAT.
function animatedPng(data: Uint8Array) {
  const png = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  for (let offset = 8; offset + 12 <= png.length; offset += 12 + png.readUInt32BE(offset)) {
    const type = png.toString("ascii", offset + 4, offset + 8);
    if (type === "acTL") return true;
    if (type === "IDAT") break;
  }
  return false;
}

export const encodeArtwork = Effect.fn("Community.encodeArtwork")(function* (
  path: string,
  data: Uint8Array,
  kind: "market" | "serviceIcon",
) {
  const bytes = yield* Effect.tryPromise({
    try: async () => {
      const image = sharp(data, { limitInputPixels: 16_000_000, failOn: "warning" });
      const info = await image.metadata();
      if (
        !["png", "jpeg", "webp"].includes(info.format) ||
        info.width > 1920 ||
        (info.pages ?? 1) > 1 ||
        (path.endsWith(".png") && info.format !== "png") ||
        (kind === "serviceIcon" &&
          (info.width !== info.height ||
            info.width < 256 ||
            info.width > 1024 ||
            animatedPng(data)))
      )
        return null;
      return image.webp({ quality: 85 }).toBuffer();
    },
    catch: () => reject("image", path, "图片无法解码，请重新导出。"),
  });
  if (!bytes)
    return yield* reject(
      "image",
      path,
      kind === "serviceIcon"
        ? "请使用边长 256 至 1024 像素的正方形静态 PNG 图标。"
        : "请使用宽度不超过 1920 像素的静态图片。",
    );
  const hash = yield* Digest.Digest;
  const key = (yield* hash.digestHex(Digest.sha256, bytes)) + ".webp";
  return { key, bytes };
});

export const artwork = Effect.fn("Community.artwork")(function* (files: Files, required: boolean) {
  const read = (name: string) =>
    Buffer.from(files.get(name) ?? [])
      .toString("utf8")
      .trim();
  const images = new Map<string, string>(),
    assets = new Map<string, Uint8Array>();
  const names = [...files.keys()].filter((p) => p.startsWith("market/screenshots/")).sort();
  if (names.length > 10 || (required && !names.length))
    return yield* reject("screenshots", "market/screenshots", "插件需要 1 至 10 张截图。");
  if (required && !files.has("market/icon.png"))
    return yield* reject("missing", "market/icon.png", "请添加插件图标。");
  for (const [path, data] of files) {
    if (path.startsWith("market/screenshots/") && !mediaPath.test(path))
      return yield* reject("image", path, "只支持 PNG、JPEG 或 WebP。");
    if (!mediaPath.test(path)) continue;
    const { key, bytes } = yield* encodeArtwork(path, data, "market");
    assets.set(key, bytes);
    images.set(path, key);
  }
  const cap = yield* parseFile("market/captions.json", () =>
    captions(read("market/captions.json") || "{}"),
  );
  return {
    assets,
    media: {
      ...(images.has("market/icon.png") ? { icon: images.get("market/icon.png")! } : {}),
      ...(images.has("market/cover.png") ? { cover: images.get("market/cover.png")! } : {}),
      screenshots: names.map((path) => ({
        url: images.get(path)!,
        ...(cap[path.slice(19)] ? { caption: cap[path.slice(19)]! } : {}),
      })),
    },
  };
});
export const check = Effect.fn("Community.check")(function* (
  rev: Revision,
  files: Files,
  scan: Scan,
) {
  if (!validRevision(rev))
    return yield* reject("version", "version", "请使用与提交对应的三段版本号。");
  const hash = yield* Digest.Digest;
  const read = (name: string) =>
    Buffer.from(files.get(name) ?? [])
      .toString("utf8")
      .trim();
  const verified = rev.verified;
  if (!verified) {
    const missing = bilingualIssue(rev.kind, files);
    if (missing) return yield* deny(missing);
  }
  const author = verified?.author ?? rev.repo.split("/")[0]!;
  const plugin = rev.kind === "plugin";
  const metadata = plugin ? "plugin.json" : "market/listing.json";
  const manifest = plugin
    ? yield* parseFile(metadata, () => decodePlugin(read(metadata)))
    : undefined;
  const skill =
    !plugin && !verified ? yield* parseFile(metadata, () => listing(read(metadata))) : undefined;
  const id = verified?.id ?? manifest?.id ?? skill!.id;
  const category = verified?.category ?? manifest?.category ?? skill!.category;
  if (
    !verified &&
    (!itemPattern.test(id) ||
      !id.startsWith(author.toLowerCase() + ".") ||
      id.startsWith("trial.") ||
      reservedName.test(author) ||
      reservedName.test(id))
  )
    return yield* reject("impersonation", metadata, "请使用实际作者和作品编号，避免保留名称。");
  if (!verified && (manifest?.version ?? skill?.version) !== rev.version)
    return yield* reject("version", metadata, "版本号必须与 GitHub 版本标签一致。");
  const problem = manifest && manifestProblem(manifest);
  if (problem) return yield* reject("permission", metadata, problem.hint);
  const hosts =
    manifest?.permissions.find((p) => p.kind === "network")?.hosts ??
    verified?.hosts ??
    skill?.hosts ??
    [];
  if (hosts.some((h) => (plugin || h !== "localhost") && !/^([a-z0-9-]+\.)+[a-z]{2,}$/u.test(h)))
    return yield* reject("permission", metadata, "请逐个填写允许访问的域名。");
  yield* inspect(files, hosts, scan, verified?.exceptions);
  const licenseFile =
    [...files.keys()].find((p) => /^license(?:\.md|\.txt)?$/iu.test(p)) ?? "LICENSE";
  const licenseText = read(licenseFile),
    license = licenseType(licenseText);
  if (
    !license ||
    licenseText.length > 40000 ||
    (verified &&
      verified.licenseDigest !== (yield* hash.digestHex(Digest.sha256, one(licenseText))))
  )
    return yield* reject(
      "license",
      licenseFile,
      "请提供允许再分发的原始许可证。认证来源许可变更须重新核对。",
    );
  if (!read("SKILL.md")) return yield* reject("missing", "SKILL.md", "请补充使用说明。");
  const change = files.has("market/changes.json")
    ? yield* parseFile("market/changes.json", () => changes(read("market/changes.json")))
    : undefined;
  const detail = decodeText({ zh: read("market/about.md"), en: read("market/about.en.md") });
  const source =
    "https://github.com/" +
    rev.repo +
    "/tree/" +
    rev.commit +
    (verified ? "/" + verified.path : "");
  const label = verified ? ("verified" as const) : ("community" as const);
  const extras = {
    label,
    source,
    author,
    commit: rev.commit,
    ownerId: rev.ownerId,
    repoId: rev.repoId,
    license,
    licenseText,
    updatedAt: rev.date,
    distribution: "community" as const,
    ...(change ? { changes: change } : {}),
  };
  const { assets, media } = yield* artwork(files, plugin && !verified);
  let entry: Entry["entry"];
  if (manifest) {
    const zip = new JSZip();
    for (const path of pluginFiles) {
      const data = files.get(path);
      const limit = pluginFileLimits[path];
      if (!data || data.length > limit || !read(path))
        return yield* reject("missing", path, "请核对插件必需文件和大小。");
      zip.file(path, data, {
        createFolders: false,
        date: DateTime.toDateUtc(DateTime.makeUnsafe("1980-01-01T00:00:00Z")),
      });
    }
    if (!/\bfunction\s+run\s*\(/u.test(read("tools.js")))
      return yield* reject("format", "tools.js", "请定义 run 方法。");
    const bytes = yield* Effect.tryPromise({
      try: () => zip.generateAsync({ type: "uint8array", compression: "DEFLATE" }),
      catch: () => reject("zip", "tools.js", "打包失败。"),
    });
    if (bytes.length > maxBytes)
      return yield* reject("size", "panel.html", "插件压缩包不能超过 50 MB。");
    const digest = yield* hash.digestHex(Digest.sha256, bytes);
    assets.set(digest + ".zip", bytes);
    entry = yield* parseFile(metadata, () =>
      decodeListing({
        ...manifest,
        ...extras,
        detail: verified ? manifest.summary : detail,
        digest,
        bytes: bytes.length,
        ...media,
      }),
    );
  } else {
    const headers = yield* parseFile("SKILL.md", () =>
      decodeHeaders(
        parse(/^---\r?\n([\s\S]*?)\r?\n---/u.exec(read("SKILL.md"))?.[1] ?? "", {
          maxAliasCount: 0,
        }),
      ),
    );
    const folder = verified?.folder ?? id;
    if (!verified && headers.name !== id.split(".")[1] && headers.name !== id)
      return yield* reject("name", "SKILL.md", "技能 name 需与作品短名一致。");
    const payload = new Map([...files].filter(([n]) => !n.startsWith("market/")));
    const zip = yield* zipFiles(headers.name, payload, rev.version, id).pipe(
      Effect.mapError(() => reject("zip", "SKILL.md", "请检查文件名、大小和技能说明。")),
    );
    assets.set(folder + "/" + zip.info.sha256 + ".zip", zip.bytes);
    entry = yield* parseFile(metadata, () =>
      decodeSkill({
        ...extras,
        id,
        via: "zip",
        folder,
        package: zip.info,
        name: verified?.name ?? skill?.name ?? plain(headers.name),
        ...(verified?.agents ? { agents: verified.agents } : {}),
        ...(verified?.exceptions?.length ? { safetyNotes: notes(verified.exceptions) } : {}),
        summary: skill?.summary ?? plain(headers.description),
        detail: verified ? plain("") : detail,
        tags: verified?.tags ?? skill?.tags ?? [],
        needs: verified?.needs ?? skill?.needs ?? [],
        examples: verified?.examples ?? skill?.examples ?? [],
        displayVersion: verified ? rev.commit.slice(0, 12) : rev.version,
      }),
    );
  }
  if (!verified && [entry.name.zh, entry.name.en].some((x) => reservedName.test(x)))
    return yield* reject("impersonation", metadata, "作品名称不能冒充官方或认证来源。");
  const item: Entry = {
    repoId: rev.repoId,
    ownerId: rev.ownerId,
    repo: rev.repo,
    commit: rev.commit,
    version: rev.version,
    category,
    files: [...assets.keys()],
    entry,
  };
  return { item, assets };
});
