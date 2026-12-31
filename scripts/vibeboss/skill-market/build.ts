#!/usr/bin/env node
import { policyFields, notes } from "../community/reviewed.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  MARKET_MAX_ZIP_BYTES,
  MarketDate,
  MarketDescription,
  MarketDigest,
  MarketGroup,
  MarketText,
  MarketId,
  type MarketIndex,
  MarketPublication,
  MarketLark,
  MarketMember,
  MarketPackageBase,
  type MarketSkill,
} from "@t3tools/contracts/vibebossMarket";
import { SYNC_SKILL_MAX_BYTES } from "@t3tools/contracts/vibebossSync";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import * as Arr from "effect/Array";
import * as Equal from "effect/Equal";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as Digest from "effect/crypto/Digest";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import ignore from "ignore";
import JSZip from "jszip";
import { parse } from "yaml";

const Source = Schema.Struct({
  repo: Schema.String.check(Schema.isPattern(/^[\w-]+\/[\w-][\w.-]*$/u)),
  commit: Schema.String.check(Schema.isPattern(/^[a-f0-9]{40}$/u)),
  path: Schema.String.check(Schema.isPattern(/^[\w-]+(?:\/[\w-]+)*$/u)),
  reviewedAt: MarketDate,
});
type Source = typeof Source.Type;
const Legacy = Schema.Struct({
  version: Schema.String.check(Schema.isPattern(/^[a-f0-9]{12}$/u)),
  sha256: MarketDigest,
});
const Local = { folder: MarketId, legacy: Schema.optionalKey(Legacy) };
const Draft = Schema.Union([
  Schema.Struct({
    ...MarketDescription.fields,
    via: Schema.Literal("zip"),
    ...Local,
    from: Schema.optionalKey(Source),
  }),
  Schema.Struct({
    ...MarketDescription.fields,
    via: Schema.Literal("bundle"),
    members: Schema.NonEmptyArray(Schema.Struct({ ...MarketMember.fields, ...Local })),
  }),
  Schema.Struct({ ...MarketDescription.fields, ...MarketLark.fields, source: Schema.String }),
]);
type Draft = typeof Draft.Type;
const Catalog = Schema.Struct({
  ...policyFields,
  groups: Schema.NonEmptyArray(MarketGroup),
  featured: Schema.Array(MarketId).check(Schema.isUnique()),
  skills: Schema.NonEmptyArray(Schema.Record(Schema.String, Schema.Unknown)),
});
const officialCopy = Schema.decodeUnknownEffect(
  Schema.Struct({
    summary: MarketText,
    detail: MarketText,
    examples: Schema.NonEmptyArray(MarketText),
  }),
);
const emptyText = { zh: "", en: "" };
const decodeCatalog = Schema.decodeUnknownEffect(Schema.fromJsonString(Catalog));
const decodeDraft = Schema.decodeUnknownEffect(Draft);
const decodeDescription = Schema.decodeEffect(MarketDescription);
const decodeIndex = Schema.decodeEffect(MarketPublication);
const decodeBase = Schema.decodeEffect(MarketPackageBase);
const decodePrevious = Schema.decodeEffect(Schema.fromJsonString(MarketPublication));
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const prettyJson = Schema.encodeEffect(fromJsonStringPretty(Schema.Unknown));
const zipDate = DateTime.toDateUtc(DateTime.makeUnsafe("1980-01-01T00:00:00Z"));
const filename = ".vibeboss-builtin.json";
const official = "AKin-lvyifang/vibeboss-skills";
type Files = ReadonlyMap<string, Uint8Array>;

export class BuildError extends Schema.TaggedError<BuildError>()("MarketBuildError", {
  skill: Schema.String,
  problem: Schema.String,
}) {
  override get message() {
    return `${this.skill}: ${this.problem}`;
  }
}

const validateCatalog = Effect.fn("SkillMarket.validateCatalog")(function* (text: string) {
  const {
    skills,
    groups,
    featured,
    exceptions = [],
  } = yield* decodeCatalog(text).pipe(
    Effect.mapError((e) => new BuildError({ skill: "catalog.json", problem: e.message })),
  );
  const ids = new Set<string>(),
    folders = new Set<string>();
  const entries: Draft[] = [];
  for (const raw of skills) {
    const skill = String(raw.id ?? "missing id");
    if (raw.label === "official")
      yield* officialCopy(raw).pipe(
        Effect.mapError((e) => new BuildError({ skill, problem: e.message })),
      );
    const draft =
      raw.label === "verified"
        ? {
            ...raw,
            summary: raw.via === "lark-cli" ? raw.summary : emptyText,
            detail: emptyText,
            examples: [],
          }
        : raw;
    const item = yield* decodeDraft(draft).pipe(
      Effect.mapError((e) => new BuildError({ skill, problem: e.message })),
    );
    if (ids.has(item.id)) return yield* new BuildError({ skill, problem: "duplicate listing" });
    ids.add(item.id);
    const verified = item.via === "lark-cli" || (item.via === "zip" && item.from !== undefined);
    if (item.label !== (verified ? "verified" : "official"))
      return yield* new BuildError({
        skill,
        problem: "verified skills require a pinned source; official skills use local files",
      });
    const members = item.via === "zip" ? [item] : item.members;
    const seen = new Set<string>();
    for (const member of members) {
      const folder = "folder" in member ? member.folder : member.id;
      if (seen.has(member.id) || folders.has(folder.toLowerCase()) || invalidPart(folder))
        return yield* new BuildError({ skill, problem: `invalid or duplicate member: ${folder}` });
      seen.add(member.id);
      folders.add(folder.toLowerCase());
    }
    entries.push(item);
  }
  const assigned = new Set<string>(),
    groupIds = new Set<string>();
  for (const group of groups) {
    if (groupIds.has(group.id))
      return yield* new BuildError({ skill: group.id, problem: "duplicate group" });
    groupIds.add(group.id);
    for (const skill of group.skills) {
      if (!ids.has(skill))
        return yield* new BuildError({ skill, problem: `unknown listing in group ${group.id}` });
      if (assigned.has(skill))
        return yield* new BuildError({ skill, problem: "listing appears in multiple groups" });
      assigned.add(skill);
    }
  }
  for (const skill of ids)
    if (!assigned.has(skill)) return yield* new BuildError({ skill, problem: "missing group" });
  for (const skill of featured)
    if (!ids.has(skill))
      return yield* new BuildError({ skill, problem: "unknown featured listing" });
  return { entries, groups, featured, folders, exceptions };
});

// Read Git objects without a checkout: filters and platform newline conversion must not change bytes.
const git = Effect.fn("SkillMarket.git")(
  function* (cwd: string, args: readonly string[], input?: string) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const child = yield* spawner.spawn(
      ChildProcess.make("git", args, {
        cwd,
        stdin: input === undefined ? "ignore" : Stream.make(Buffer.from(input)),
        env: { GIT_TERMINAL_PROMPT: "0" },
      }),
    );
    const [chunks, stderr, code] = yield* Effect.all(
      [
        Stream.runCollect(child.stdout),
        Stream.mkString(Stream.decodeText(child.stderr)),
        child.exitCode,
      ],
      { concurrency: "unbounded" },
    );
    if (code !== 0)
      return yield* new BuildError({
        skill: args[0] ?? "git",
        problem: stderr.trim().slice(0, 320),
      });
    return Buffer.concat(chunks);
  },
  Effect.scoped,
  Effect.timeout("2 minutes"),
);
const gitText = (cwd: string, ...args: string[]) =>
  git(cwd, args).pipe(Effect.map((buffer) => buffer.toString("utf8").trimEnd()));

const pinnedRepo = Effect.fn("SkillMarket.pinnedRepo")(function* (cache: string, from: Source) {
  const fs = yield* FileSystem.FileSystem,
    path = yield* Path.Path;
  const dir = path.join(cache, from.repo + ".git");
  if (!(yield* fs.exists(path.join(dir, "HEAD")))) {
    yield* fs.makeDirectory(dir, { recursive: true });
    yield* git(dir, ["init", "--bare", "--quiet"]);
  }
  const object = from.commit + "^{commit}";
  if (!(yield* Effect.isSuccess(git(dir, ["cat-file", "-e", object])))) {
    yield* git(dir, [
      "fetch",
      "--no-tags",
      "--depth=1",
      `https://github.com/${from.repo}.git`,
      from.commit,
    ]);
  }
  const date = yield* gitText(dir, "show", "-s", "--format=%cs", from.commit);
  return { dir, date };
});

const importedFiles = Effect.fn("SkillMarket.importedFiles")(function* (
  skill: string,
  dir: string,
  from: Source,
) {
  const tree = yield* gitText(dir, "ls-tree", "-rz", "--long", `${from.commit}:${from.path}`);
  const blobs = [];
  let size = 0;
  for (const row of tree.split("\0").filter(Boolean)) {
    const [metadata, ...rest] = row.split("\t");
    const [mode, type, oid, length] = metadata!.split(/\s+/u);
    const file = rest.join("\t");
    if (type !== "blob" || !oid || !/^100(?:644|755)$/u.test(mode!))
      return yield* new BuildError({ skill, problem: `link or unsupported file: ${file}` });
    size += Number(length);
    if (size > SYNC_SKILL_MAX_BYTES)
      return yield* new BuildError({ skill, problem: "unpacked size exceeds 10 MiB" });
    blobs.push({ file, oid });
  }
  const data = yield* git(dir, ["cat-file", "--batch"], blobs.map((b) => b.oid + "\n").join(""));
  const files = new Map<string, Uint8Array>();
  let offset = 0;
  for (const { file, oid } of blobs) {
    const end = data.indexOf(10, offset);
    const [actual, type, length] = data.toString("ascii", offset, end).split(" ");
    const next = end + 1 + Number(length);
    if (actual !== oid || type !== "blob" || data[next] !== 10)
      return yield* new BuildError({ skill, problem: `incomplete Git object: ${file}` });
    files.set(file, data.subarray(end + 1, next));
    offset = next + 1;
  }
  const licensed = yield* includeSkillLicense(files, from, (args) => git(dir, args));
  if (!licensed) return yield* new BuildError({ skill, problem: "missing license file" });
  return files;
});

// First imports and daily updates must package the same bytes from the same revision.
export const includeSkillLicense = Effect.fn("SkillMarket.includeSkillLicense")(function* <E, R>(
  files: Map<string, Uint8Array>,
  { repo, commit }: Pick<Source, "repo" | "commit">,
  read: (args: readonly string[]) => Effect.Effect<Buffer, E, R>,
) {
  if ([...files.keys()].some((key) => /^license(?:\.txt|\.md)?$/iu.test(key))) return true;
  const tree = yield* read(["ls-tree", "-lz", commit]);
  const root = tree
    .toString("utf8")
    .split("\0")
    .find((row) => /\tlicense(?:\.md|\.txt)?$/iu.test(row));
  if (root) {
    const [mode, type, oid, length] = root.split(/\s+/u);
    if (
      type !== "blob" ||
      !oid ||
      !/^100(?:644|755)$/u.test(mode!) ||
      Number(length) > SYNC_SKILL_MAX_BYTES
    )
      return false;
    files.set("LICENSE", yield* read(["cat-file", "blob", oid]));
  } else if (
    repo === "vercel-labs/agent-skills" &&
    /^license:\s*MIT\s*$/imu.test(Buffer.from(files.get("SKILL.md") ?? []).toString()) &&
    /^## License\s+MIT\s*$/imu.test((yield* read(["show", commit + ":README.md"])).toString())
  ) {
    files.set("LICENSE", Buffer.from(vercelLicense));
  } else return false;
  return true;
});

const vercelLicense = `MIT License

Copyright (c) Vercel, Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

Distribution note from VibeBoss: upstream declares MIT in README and SKILL.md
without a license file. This copy includes the standard MIT text.
上游在 README 和 SKILL.md 声明 MIT，未附原文。
`;

// Keep the exclusions in sync with SyncSkills.forbidden; never import the server into the build tool.
const skipped = new Set([
  "node_modules",
  ".venv",
  "venv",
  "__pycache__",
  ".git",
  "ms-playwright",
  ".trash",
  "synced",
  ".ds_store",
  filename,
]);
function invalidPart(part: string) {
  return (
    !part ||
    part === "." ||
    part === ".." ||
    part.length > 255 ||
    /[<>:"/\\|?*]|[ .]$/u.test(part) ||
    Array.from(part).some((c) => c.charCodeAt(0) < 32) ||
    /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(part) ||
    skipped.has(part.toLowerCase()) ||
    part.endsWith(".tmp") ||
    (/^\.env(?:\.|$)/iu.test(part) && part !== ".env.example") ||
    /(?:\.(?:pem|key|p12)$|^id_(?:rsa|ed25519)|^credentials.*\.json$|^\.credentials\.json$|^auth\.json$)/iu.test(
      part,
    )
  );
}

const userDocs = new Set([
  "user/README.md",
  "user/anti-patterns/README.md",
  "user/history/README.md",
  "user/portraits/README.md",
]);
function inspectFiles(skill: string, files: Files) {
  const main = files.get("SKILL.md");
  if (!main) return "missing SKILL.md";
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(
    Buffer.from(main).toString("utf8"),
  );
  if (!frontmatter) return "missing SKILL.md frontmatter";
  const metadata: unknown = parse(frontmatter[1]!);
  if (!metadata || typeof metadata !== "object" || !("name" in metadata) || metadata.name !== skill)
    return "SKILL.md name does not match folder";
  const exclusions = ignore().add(Buffer.from(files.get(".gitignore") ?? []).toString("utf8"));
  const used = new Map<string, string>();
  for (const file of files.keys()) {
    if (file.split("/").some(invalidPart))
      return `unsupported file name or sync exclusion: ${file}`;
    if (exclusions.ignores(file)) return `excluded by .gitignore: ${file}`;
    if (
      skill === "human-doc-writing" &&
      file.toLowerCase().startsWith("user/") &&
      !userDocs.has(file)
    )
      return `private writing data: ${file}`;
    let prefix = "";
    for (const part of file.split("/")) {
      prefix = prefix ? prefix + "/" + part : part;
      const key = prefix.normalize("NFC").toLowerCase();
      const previous = used.get(key);
      if (previous !== undefined && previous !== prefix)
        return `case collision: ${previous} / ${prefix}`;
      used.set(key, prefix);
    }
  }
  return {
    description:
      "description" in metadata && typeof metadata.description === "string"
        ? metadata.description
        : "",
  };
}

export const zipFiles = Effect.fn("SkillMarket.zip")(function* (
  skill: string,
  files: Files,
  displayVersion?: string,
  listing = skill,
) {
  const inspected = yield* Effect.try({
    try: () => inspectFiles(skill, files),
    catch: () => new BuildError({ skill, problem: "invalid SKILL.md or .gitignore" }),
  });
  if (typeof inspected === "string") return yield* new BuildError({ skill, problem: inspected });
  const digest = yield* Digest.Digest;
  const zip = new JSZip();
  const hashes: Record<string, string> = Object.create(null);
  let unpackedBytes = 0;
  for (const file of [...files.keys()].sort()) {
    const bytes = files.get(file)!;
    unpackedBytes += bytes.length;
    if (unpackedBytes > SYNC_SKILL_MAX_BYTES)
      return yield* new BuildError({ skill, problem: "unpacked size exceeds 10 MiB" });
    hashes[file] = yield* digest.digestHex(Digest.sha256, bytes);
    zip.file(file, bytes, { date: zipDate, createFolders: false });
  }
  const marker = yield* encodeJson({
    id: skill,
    listing,
    sha256: "0".repeat(64),
    files: hashes,
    displayVersion,
  });
  if (unpackedBytes + Buffer.byteLength(marker + "\n") > SYNC_SKILL_MAX_BYTES)
    return yield* new BuildError({ skill, problem: "unpacked files and marker exceed 10 MiB" });
  const bytes = yield* Effect.tryPromise({
    try: () =>
      zip.generateAsync({
        type: "nodebuffer",
        compression: "DEFLATE",
        compressionOptions: { level: 9 },
      }),
    catch: () => new BuildError({ skill, problem: "could not create ZIP" }),
  });
  if (bytes.length > MARKET_MAX_ZIP_BYTES)
    return yield* new BuildError({ skill, problem: "ZIP exceeds 5 MiB" });
  const reopened = yield* Effect.tryPromise({
    try: () => JSZip.loadAsync(bytes),
    catch: () => new BuildError({ skill, problem: "could not reopen ZIP" }),
  });
  if (Object.keys(reopened.files).length !== files.size)
    return yield* new BuildError({ skill, problem: "ZIP entry count changed" });
  for (const [file, original] of files) {
    const entry = reopened.file(file);
    const restored =
      entry &&
      (yield* Effect.tryPromise({
        try: () => entry.async("nodebuffer"),
        catch: () => new BuildError({ skill, problem: `cannot unpack ${file}` }),
      }));
    if (!restored?.equals(original))
      return yield* new BuildError({ skill, problem: `ZIP verification failed: ${file}` });
  }
  const sha256 = yield* digest.digestHex(Digest.sha256, bytes);
  return {
    bytes,
    description: inspected.description,
    info: { sha256, bytes: bytes.length, unpackedBytes, files: files.size },
  };
});

const trackedFiles = Effect.fn("SkillMarket.trackedFiles")(function* (repo: string) {
  const dirty = yield* gitText(
    repo,
    "status",
    "--porcelain=v1",
    "--untracked-files=all",
    "--",
    "skills",
    "catalog.json",
  );
  if (dirty)
    return yield* new BuildError({ skill: "skills", problem: `uncommitted files: ${dirty}` });
  const extra = yield* gitText(repo, "ls-files", "--others", "-z", "--", "skills");
  if (extra)
    return yield* new BuildError({
      skill: "skills",
      problem: `untracked file: ${extra.split("\0")[0]}`,
    });
  const rows = yield* gitText(repo, "ls-files", "--stage", "-z", "--", "skills");
  const paths = new Map<string, string[]>();
  for (const row of rows.split("\0").filter(Boolean)) {
    const full = row.slice(row.indexOf("\t") + 1);
    const [, skill, ...parts] = full.split("/");
    if (!skill || !parts.length || !/^100(?:644|755) /u.test(row))
      return yield* new BuildError({
        skill: skill ?? "skills",
        problem: `link or unsupported file: ${full}`,
      });
    const names = paths.get(skill) ?? [];
    names.push(parts.join("/"));
    paths.set(skill, names);
  }
  return paths;
});

const localFiles = Effect.fn("SkillMarket.localFiles")(function* (
  repo: string,
  skill: string,
  names: readonly string[],
) {
  const fs = yield* FileSystem.FileSystem,
    path = yield* Path.Path;
  const files = new Map<string, Uint8Array>();
  for (const file of names) {
    const target = path.join(repo, "skills", skill, file);
    const info = yield* fs.lstat(target);
    if (info.type !== "File")
      return yield* new BuildError({ skill, problem: `not a regular file: ${file}` });
    if (Number(info.size) > SYNC_SKILL_MAX_BYTES)
      return yield* new BuildError({ skill, problem: `file exceeds 10 MiB: ${file}` });
    files.set(file, yield* fs.readFile(target));
  }
  return files;
});

// A text-only CLI listing has no skill folder. Ignore commits editing other entries in catalog.json.
const entryDate = Effect.fn("SkillMarket.entryDate")(function* (repo: string, id: string) {
  const log = yield* gitText(repo, "log", "--format=%H %cs", "--", "catalog.json");
  let date = "";
  let previous: (typeof Catalog.Type)["skills"][number] | undefined;
  for (const row of log.split("\n")) {
    const [hash, day] = row.split(" ");
    const catalog = yield* decodeCatalog(yield* gitText(repo, "show", hash + ":catalog.json"));
    const value = catalog.skills.find((s) => s.id === id);
    if (!value || (previous && !Equal.equals(value, previous))) break;
    date = day!;
    previous = value;
  }
  return date;
});

export function changes(index: MarketIndex, previous?: MarketIndex) {
  const old = new Map(previous?.skills.map((s) => [s.id, s]));
  const result: { added: string[]; updated: string[]; removed: string[]; unchanged: string[] } = {
    added: [],
    updated: [],
    removed: [],
    unchanged: [],
  };
  for (const skill of index.skills) {
    const prior = old.get(skill.id);
    if (!prior) result.added.push(skill.id);
    else if (Equal.equals(prior, skill)) result.unchanged.push(skill.id);
    else result.updated.push(skill.id);
    old.delete(skill.id);
  }
  result.removed.push(...old.keys());
  return result;
}

export const buildMarket = Effect.fn("SkillMarket.build")(function* (options: {
  repo: string;
  output: string;
  cache?: string;
  packageBase?: string;
  previous?: string;
}) {
  const fs = yield* FileSystem.FileSystem,
    path = yield* Path.Path;
  const repo = path.resolve(options.repo),
    output = path.resolve(options.output);
  const packageBase = yield* decodeBase(options.packageBase ?? "packages/");
  const previous = options.previous
    ? yield* decodePrevious(yield* fs.readFileString(options.previous))
    : undefined;
  const local = yield* trackedFiles(repo);
  const catalog = yield* validateCatalog(yield* fs.readFileString(path.join(repo, "catalog.json")));
  const cache = options.cache ?? (yield* fs.makeTempDirectoryScoped({ prefix: "skill-sources-" }));
  const upstreams = new Map<string, { dir: string; date: string }>();
  const skills: MarketSkill[] = [];
  const warnings = new Set<string>();
  const archive = Effect.fn("SkillMarket.archive")(function* (
    spec: { folder: string; legacy?: typeof Legacy.Type; from?: Source; displayVersion?: string },
    siblings: readonly string[],
    listing: string,
  ) {
    const { folder, from, legacy } = spec;
    let files: Files, date: string, source: string;
    if (from) {
      const key = from.repo + "@" + from.commit;
      const upstream = upstreams.get(key) ?? (yield* pinnedRepo(cache, from));
      upstreams.set(key, upstream);
      files = yield* importedFiles(folder, upstream.dir, from);
      date = upstream.date;
      source = `https://github.com/${from.repo}/tree/${from.commit}/${from.path}`;
    } else {
      const names = local.get(folder);
      if (!names)
        return yield* new BuildError({ skill: folder, problem: "missing tracked skill directory" });
      files = yield* localFiles(repo, folder, names);
      local.delete(folder);
      const [hash, day] = (yield* gitText(
        repo,
        "log",
        "-1",
        "--format=%H %cs",
        "--",
        "skills/" + folder,
      )).split(" ");
      date = day!;
      source = `https://github.com/${official}/tree/${hash}/skills/${folder}`;
    }
    for (const [file, bytes] of files) {
      if (!file.endsWith(".md")) continue;
      for (const match of Buffer.from(bytes)
        .toString("utf8")
        .matchAll(/\.\.\/([\w.-]+)\//gu)) {
        const other = match[1]!;
        if (
          other !== folder &&
          catalog.folders.has(other.toLowerCase()) &&
          !siblings.includes(other)
        )
          warnings.add(`${folder} -> ${other} (${file})`);
      }
    }
    for (const item of catalog.exceptions.filter((e) => e.work === folder)) {
      const data = files.get(item.file);
      if (!data || (yield* (yield* Digest.Digest).digestHex(Digest.sha256, data)) !== item.sha256)
        return yield* new BuildError({
          skill: folder,
          problem: "Reviewed file changed: " + item.file,
        });
    }
    const { info, bytes, description } = yield* zipFiles(
      folder,
      files,
      spec.displayVersion ?? date,
      listing,
    );
    const destination = path.join(output, "packages", folder);
    yield* fs.makeDirectory(destination, { recursive: true });
    yield* fs.writeFile(path.join(destination, info.sha256 + ".zip"), bytes);
    return {
      date,
      source,
      description,
      artifact: {
        folder,
        package: info,
        ...(legacy?.sha256 === info.sha256 ? { legacyVersion: legacy.version } : {}),
      },
    };
  });
  for (const item of catalog.entries) {
    const folders = item.via === "bundle" ? item.members.map((m) => m.folder) : [item.id];
    const safetyNotes = notes(catalog.exceptions.filter((e) => folders.includes(e.work)));
    const description = {
      ...(yield* decodeDescription(item)),
      ...(safetyNotes.length ? { safetyNotes } : {}),
    };
    if (item.via === "lark-cli") {
      const updatedAt = yield* entryDate(repo, item.id);
      skills.push({ ...item, updatedAt });
    } else if (item.via === "bundle") {
      const members = [],
        siblings = item.members.map((m) => m.folder);
      let updatedAt = "";
      for (const member of item.members) {
        const { artifact, date } = yield* archive(
          { ...member, ...(item.displayVersion ? { displayVersion: item.displayVersion } : {}) },
          siblings,
          item.id,
        );
        if (date > updatedAt) updatedAt = date;
        members.push({ id: member.id, name: member.name, ...artifact });
      }
      if (!Arr.isArrayNonEmpty(members))
        return yield* new BuildError({ skill: item.id, problem: "empty bundle" });
      const commit = yield* gitText(
        repo,
        "log",
        "-1",
        "--format=%H",
        "--",
        ...siblings.map((folder) => "skills/" + folder),
      );
      skills.push({
        ...description,
        via: item.via,
        source: `https://github.com/${official}/tree/${commit}/skills`,
        updatedAt,
        members,
      });
    } else {
      const { artifact, source, date, description: original } = yield* archive(item, [], item.id);
      const summary = item.from ? { zh: original, en: original } : description.summary;
      skills.push({ ...description, summary, via: item.via, ...artifact, source, updatedAt: date });
    }
  }
  if (local.size)
    return yield* new BuildError({
      skill: [...local.keys()].join(", "),
      problem: "unlisted skill directory",
    });
  const updatedAt = yield* gitText(
    repo,
    "log",
    "-1",
    "--format=%cI",
    "--",
    "catalog.json",
    "skills",
  );
  const index = yield* decodeIndex({
    format: 1,
    updatedAt,
    packageBase,
    groups: catalog.groups,
    featured: catalog.featured,
    skills,
  });
  yield* fs.makeDirectory(output, { recursive: true });
  const file = path.join(output, "index.json");
  yield* fs.writeFileString(file + ".tmp", (yield* prettyJson(index)) + "\n");
  yield* fs.rename(file + ".tmp", file);
  return { index, changes: changes(index, previous), warnings: [...warnings] };
}, Effect.scoped);

const command = Command.make(
  "build-skill-market",
  {
    repo: Flag.String("repo").pipe(
      Flag.withDescription("Path to the checked-out vibeboss-skills repository."),
    ),
    output: Flag.String("out").pipe(
      Flag.withDescription("Destination for index.json and packages/."),
    ),
    packageBase: Flag.String("package-base").pipe(
      Flag.withSchema(MarketPackageBase),
      Flag.withDefault("packages/"),
    ),
    cache: Flag.String("cache").pipe(
      Flag.withDescription("Optional directory for pinned upstream Git objects."),
      Flag.optional,
    ),
    previous: Flag.String("previous").pipe(
      Flag.withDescription(
        "Downloaded live index.json for comparison. Omit for the first release.",
      ),
      Flag.optional,
    ),
  },
  ({ repo, output, packageBase, cache, previous }) =>
    Effect.gen(function* () {
      const built = yield* buildMarket({
        repo,
        output,
        packageBase,
        ...(Option.isSome(cache) ? { cache: cache.value } : {}),
        ...(Option.isSome(previous) ? { previous: previous.value } : {}),
      });
      yield* Console.log(
        yield* prettyJson({
          listings: built.index.skills.length,
          ...built.changes,
          warnings: built.warnings,
        }),
      );
    }),
);

if (import.meta.main) {
  Command.run(command, { version: "1.0.0" }).pipe(
    Effect.provide([NodeServices.layer, NodeCrypto.layer]),
    NodeRuntime.runMain,
  );
}
