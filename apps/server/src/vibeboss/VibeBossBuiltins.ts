// oxlint-disable effecttsgo/node-builtin-import -- lark-cli is an external program; its skills are read through it.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";

import {
  type VibeBossAgentKind,
  type VibeBossBuiltin,
  type VibeBossBuiltinInstall,
  type VibeBossBuiltins,
  VibeBossError,
  type VibeBossInstallBuiltinInput,
} from "@t3tools/contracts/vibeboss";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import builtinSkillFiles from "./builtinSkills.json" with { type: "json" };
import {
  cachedDirectoryNames,
  homes,
  type Homes,
  listDirNames,
  readJson,
  readJsonStrict,
  readText,
  skillSummary,
  tomlTableNames,
  writeJson,
  writeWithBackup,
} from "./VibeBossCapabilities.ts";

const KINDS = ["claude", "codex", "agy"] as const satisfies ReadonlyArray<VibeBossAgentKind>;

/** Written into each skill VibeBoss installs, so it can tell its copies from the user's own. */
const MARKER = ".vibeboss-builtin.json";

/** The Lark skills worth a new user's context; the rest stay a `lark-cli skills` away. */
const LARK_SKILLS = [
  "lark-shared",
  "lark-im",
  "lark-doc",
  "lark-calendar",
  "lark-task",
  "lark-wiki",
  "lark-sheets",
  "lark-base",
  "lark-drive",
  "lark-mail",
  "lark-meeting",
];
const LEGACY_LARK_SKILLS = ["lark-vc", "lark-minutes"];
const ALL_LARK_SKILLS = [...LARK_SKILLS, ...LEGACY_LARK_SKILLS];

const LARK_MCP = "lark-mcp";

const BUNDLED: Readonly<Record<string, Readonly<Record<string, string>>>> = builtinSkillFiles;

const fail = (detail: string) => (cause?: unknown) => new VibeBossError({ detail, cause });
const isVibeBossError = Schema.is(VibeBossError);

const markerText = (marker: Marker) => `${JSON.stringify(marker)}\n`;
const tomlString = (value: string) => JSON.stringify(value);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export const bundleVersion = (files: Readonly<Record<string, string>>) =>
  NodeCrypto.createHash("sha256")
    .update(Object.entries(files).flat().join("\u0000"))
    .digest("hex")
    .slice(0, 12);

const descriptionOf = (skillMd: string | undefined) =>
  /^description:\s*(.*)$/m
    .exec(skillSummary(skillMd ?? "") ?? "")?.[1]
    ?.replace(/^["']|["']$/g, "") ?? "";

const larkCli = Effect.fn("VibeBossBuiltins.larkCli")(function* (args: ReadonlyArray<string>) {
  const resolved = yield* resolveSpawnCommand("lark-cli", args);
  return yield* Effect.tryPromise({
    try: (signal) =>
      new Promise<string>((resolve, reject) => {
        NodeChildProcess.execFile(
          resolved.command,
          resolved.args,
          {
            shell: resolved.shell,
            windowsHide: true,
            signal,
            timeout: 20_000,
            maxBuffer: 8 * 1024 * 1024,
            encoding: "utf8",
          },
          (error, stdout) => (error ? reject(error) : resolve(stdout)),
        );
      }),
    catch: fail("运行 lark-cli 失败"),
  });
});

const LarkSkillList = Schema.fromJsonString(
  Schema.Struct({
    skills: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        description: Schema.optional(Schema.String),
        version: Schema.optional(Schema.String),
      }),
    ),
  }),
);
const LarkSkillDir = Schema.fromJsonString(
  Schema.Struct({
    entries: Schema.Array(Schema.Struct({ path: Schema.String, is_dir: Schema.Boolean })),
  }),
);
const decodeLarkSkillList = Schema.decodeUnknownEffect(LarkSkillList);
const decodeLarkSkillDir = Schema.decodeUnknownEffect(LarkSkillDir);

/** Skills lark-cli carries, keyed by name; null when the CLI is missing. */
const larkSkillIndex = larkCli(["skills", "list"]).pipe(
  Effect.flatMap(decodeLarkSkillList),
  Effect.map((list) => {
    const index = new Map(list.skills.map((skill) => [skill.name, skill]));
    // In transitional CLI versions the old names only redirect to lark-meeting.
    if (index.has("lark-meeting")) {
      for (const id of LEGACY_LARK_SKILLS) index.delete(id);
    }
    return index;
  }),
  Effect.option,
  Effect.map(Option.getOrNull),
);

const larkSkillFiles: (
  path: string,
) => Effect.Effect<Array<[string, string]>, VibeBossError | Schema.SchemaError> = Effect.fn(
  "VibeBossBuiltins.larkSkillFiles",
)(function* (path: string) {
  const listing = yield* decodeLarkSkillDir(yield* larkCli(["skills", "list", path]));
  // lark-cli embeds its skills in the binary and has no bulk export: one process per file.
  const parts = yield* Effect.forEach(
    listing.entries,
    (entry) =>
      entry.is_dir
        ? larkSkillFiles(entry.path)
        : larkCli(["skills", "read", entry.path]).pipe(
            Effect.map((text): Array<[string, string]> => [[entry.path, text]]),
          ),
    { concurrency: 8 },
  );
  return parts.flat();
});

/** Every agent installs the same Lark skill files; read them once per lark-cli version. */
const larkFilesRead = new Map<string, Array<[string, string]>>();
const cachedLarkSkillFiles = Effect.fn("VibeBossBuiltins.cachedLarkSkillFiles")(function* (
  id: string,
  version: string | null,
) {
  const key = `${id}@${version ?? ""}`;
  const cached = larkFilesRead.get(key);
  if (cached) return cached;
  const files = yield* larkSkillFiles(id);
  larkFilesRead.set(key, files);
  return files;
});

interface Marker {
  readonly id: string;
  readonly version: string;
}

const readMarker = Effect.fn("VibeBossBuiltins.readMarker")(function* (dir: string) {
  const path = yield* Path.Path;
  const json = yield* readJson(path.join(dir, MARKER));
  return typeof json.version === "string" ? (json as unknown as Marker) : null;
});

const skillState = Effect.fn("VibeBossBuiltins.skillState")(function* (
  h: Homes,
  kind: VibeBossAgentKind,
  name: string,
  version: string | null,
  directoryNames: typeof listDirNames,
) {
  const path = yield* Path.Path;
  for (const dir of h.skillDirs[kind]) {
    if (!(yield* directoryNames(dir)).includes(name)) continue;
    const marker = yield* readMarker(path.join(dir, name));
    if (marker === null) return "own" as const;
    return version !== null && marker.version !== version
      ? ("outdated" as const)
      : ("installed" as const);
  }
  return "missing" as const;
});

/** A Lark MCP server already set up under any name counts as the user's own. */
const larkMcpState = Effect.fn("VibeBossBuiltins.larkMcpState")(function* (
  h: Homes,
  kind: VibeBossAgentKind,
) {
  const serverKeys = (json: Record<string, unknown>) =>
    Object.keys(isRecord(json.mcpServers) ? json.mcpServers : {});
  const names =
    kind === "codex"
      ? tomlTableNames(
          Option.getOrElse(yield* readText(h.codexConfig), () => ""),
          "mcp_servers",
        )
      : serverKeys(yield* readJson(kind === "claude" ? h.claudeJson : h.agyMcp));
  if (names.includes(LARK_MCP)) return "installed" as const;
  return names.some((name) => /lark|feishu/i.test(name)) ? ("own" as const) : ("missing" as const);
});

export const listBuiltins = Effect.fn("VibeBossBuiltins.list")(function* () {
  const h = yield* homes;
  const lark = yield* larkSkillIndex;
  const directoryNames = yield* cachedDirectoryNames;
  const items: Array<VibeBossBuiltin> = [];
  const installs = (
    state: (
      kind: VibeBossAgentKind,
    ) => Effect.Effect<VibeBossBuiltinInstall["state"], never, FileSystem.FileSystem | Path.Path>,
  ) =>
    Effect.forEach(KINDS, (kind) =>
      state(kind).pipe(Effect.map((value) => ({ kind, state: value }))),
    );
  for (const [id, files] of Object.entries(BUNDLED)) {
    const version = bundleVersion(files);
    items.push({
      id,
      section: "skills",
      description: descriptionOf(files["SKILL.md"]),
      recommended: true,
      needs: "none",
      installs: yield* installs((kind) => skillState(h, kind, id, version, directoryNames)),
    });
  }
  for (const id of lark ? ALL_LARK_SKILLS : LARK_SKILLS) {
    const skill = lark?.get(id);
    if (lark && !skill) continue;
    items.push({
      id,
      section: "skills",
      description: skill?.description ?? "",
      recommended: true,
      needs: "lark-cli",
      installs: yield* installs((kind) =>
        skillState(h, kind, id, skill?.version ?? null, directoryNames),
      ),
    });
  }
  items.push({
    id: LARK_MCP,
    section: "mcpServers",
    description: "",
    recommended: false,
    needs: "mcp-url",
    installs: yield* installs((kind) => larkMcpState(h, kind)),
  });
  const result: VibeBossBuiltins = { items, larkCli: lark !== null };
  return result;
});

const writeSkill = Effect.fn("VibeBossBuiltins.writeSkill")(function* (
  dir: string,
  files: ReadonlyArray<readonly [string, string]>,
  marker: Marker,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  // Files are only added or replaced: a skill's own data (like human-doc-writing's user/) survives updates.
  for (const [relative, text] of files) {
    const file = path.join(dir, relative);
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    yield* fs.writeFileString(file, text);
    if (relative.endsWith(".py") || relative.endsWith(".sh")) yield* fs.chmod(file, 0o755);
  }
  yield* fs.writeFileString(path.join(dir, MARKER), markerText(marker));
});

const installSkill = Effect.fn("VibeBossBuiltins.installSkill")(function* (
  h: Homes,
  kind: VibeBossAgentKind,
  id: string,
  lark: Map<string, { readonly version?: string | undefined }> | null,
) {
  const path = yield* Path.Path;
  const bundled = BUNDLED[id];
  if (!bundled && lark && !lark.has(id)) return;
  const version = bundled ? bundleVersion(bundled) : (lark?.get(id)?.version ?? null);
  const state = yield* skillState(h, kind, id, version, listDirNames);
  if (state === "own" || state === "installed") return;
  const files = bundled
    ? Object.entries(bundled)
    : lark
      ? (yield* cachedLarkSkillFiles(id, version)).map(
          ([file, text]) => [file.slice(id.length + 1), text] as const,
        )
      : yield* fail("先安装飞书 CLI：npm install -g @larksuite/cli")();
  const dir = path.join(h.skillDirs[kind][0]!, id);
  yield* writeSkill(dir, files, { id, version: version ?? "" });
});

const installLarkMcp = Effect.fn("VibeBossBuiltins.installLarkMcp")(function* (
  h: Homes,
  kind: VibeBossAgentKind,
  url: string | undefined,
) {
  if ((yield* larkMcpState(h, kind)) !== "missing") return;
  if (url === undefined || !/^https:\/\/\S+$/.test(url.trim())) {
    return yield* fail("请粘贴飞书生成的 MCP 地址（https 开头）")();
  }
  const address = url.trim();
  if (kind === "claude") {
    const config = yield* readJsonStrict(h.claudeJson);
    const servers = isRecord(config.mcpServers) ? config.mcpServers : {};
    yield* writeJson(h, h.claudeJson, {
      ...config,
      mcpServers: { ...servers, [LARK_MCP]: { type: "http", url: address } },
    });
  } else if (kind === "codex") {
    const text = Option.getOrElse(yield* readText(h.codexConfig), () => "").replace(/\n+$/, "");
    yield* writeWithBackup(
      h,
      h.codexConfig,
      `${text}\n\n[mcp_servers.${LARK_MCP}]\nurl = ${tomlString(address)}\n`,
    );
  } else {
    const config = yield* readJsonStrict(h.agyMcp);
    const servers = isRecord(config.mcpServers) ? config.mcpServers : {};
    yield* writeJson(h, h.agyMcp, {
      ...config,
      mcpServers: { ...servers, [LARK_MCP]: { serverUrl: address } },
    });
  }
});

/** Installs built-ins into one agent; never touches a same-named item the user set up. */
export const installBuiltin = Effect.fn("VibeBossBuiltins.install")(function* (
  input: VibeBossInstallBuiltinInput,
) {
  const h = yield* homes;
  if (h.previewOnly) return yield* fail("开发模式不改智能体的真实配置")();
  const needsLark = input.ids.some((id) => ALL_LARK_SKILLS.includes(id));
  const lark = needsLark ? yield* larkSkillIndex : null;
  yield* Effect.forEach(
    input.ids,
    (id) =>
      id === LARK_MCP
        ? installLarkMcp(h, input.kind, input.mcpUrl)
        : installSkill(h, input.kind, id, lark),
    { discard: true, concurrency: 4 },
  ).pipe(
    Effect.mapError((cause) => (isVibeBossError(cause) ? cause : fail("安装内置项失败")(cause))),
  );
  return yield* listBuiltins();
});
