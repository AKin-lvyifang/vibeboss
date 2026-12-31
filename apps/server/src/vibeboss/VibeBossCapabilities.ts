import {
  estimateTextTokens,
  VibeBossError,
  type VibeBossAgentKind,
  type VibeBossCapabilities,
  VibeBossDelistedSkill,
  type MarketDelistedSkill,
  type VibeBossCapability,
  type VibeBossCapabilitySection,
  type VibeBossListCapabilitiesInput,
  type VibeBossNativeCapabilityInstall,
  type VibeBossSetCapabilityInput,
} from "@t3tools/contracts/vibeboss";
import * as Cache from "effect/Cache";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import type { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import type { ServerSettingsService } from "../serverSettings.ts";
import { withWorkspaceLease } from "../workspace/workspaceLease.ts";
import { availableGuides } from "./SkillMarketGuides.ts";
import { agentHomes, resolvePaths } from "./VibeBoss.ts";
import { makeInstanceCapabilities } from "./VibeBossInstanceCapabilities.ts";

const KINDS = ["claude", "codex", "agy"] as const satisfies ReadonlyArray<VibeBossAgentKind>;

/** Rough context cost of one MCP tool: its name, description and input schema. */
const TOKENS_PER_MCP_TOOL = 200;

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isVibeBossError = Schema.is(VibeBossError);

const fail = (detail: string) => (cause?: unknown) => new VibeBossError({ detail, cause });

/** The frontmatter an agent keeps in context for a skill; the body loads only when the skill runs. */
export function skillSummary(text: string): string | null {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (match === null) return null;
  const kept: Array<string> = [];
  let keeping = false;
  for (const line of (match[1] ?? "").split(/\r?\n/)) {
    if (/^\S/.test(line)) keeping = /^(name|description)\s*:/.test(line);
    if (keeping) kept.push(line);
  }
  return kept.join("\n");
}

/** Codex config.toml is edited as text so the user's comments and layout survive. */
const isHeader = (line: string) => /^\s*\[/.test(line);

function blockEnd(lines: ReadonlyArray<string>, header: number): number {
  let end = header + 1;
  while (end < lines.length && !isHeader(lines[end]!)) end += 1;
  return end;
}

/** `[prefix.name]` or `[prefix."name"]`; sub-tables such as `[prefix.name.env]` are not the item. */
function tableName(line: string, prefix: string): string | null {
  const match = /^\s*\[([^[\]]+)\]\s*(#.*)?$/.exec(line);
  const key = match?.[1]?.trim();
  if (key === undefined || !key.startsWith(`${prefix}.`)) return null;
  const rest = key.slice(prefix.length + 1).trim();
  if (rest.startsWith('"')) {
    const close = rest.indexOf('"', 1);
    return close > 0 && rest.slice(close + 1).trim() === "" ? rest.slice(1, close) : null;
  }
  return rest.length > 0 && !rest.includes(".") ? rest : null;
}

export function tomlTableNames(text: string, prefix: string): Array<string> {
  const names = new Set<string>();
  for (const line of text.split("\n")) {
    const name = tableName(line, prefix);
    if (name !== null) names.add(name);
  }
  return [...names];
}

const ENABLED_LINE = /^\s*enabled\s*=\s*(true|false)\b/;

/** Codex treats a table without `enabled` as on. */
export function tomlTableEnabled(text: string, prefix: string, name: string): boolean {
  const lines = text.split("\n");
  const header = lines.findIndex((line) => tableName(line, prefix) === name);
  if (header < 0) return true;
  const value = lines
    .slice(header + 1, blockEnd(lines, header))
    .map((line) => ENABLED_LINE.exec(line)?.[1])
    .find((found) => found !== undefined);
  return value !== "false";
}

export function setTomlTableEnabled(
  text: string,
  prefix: string,
  names: ReadonlyArray<string>,
  enabled: boolean,
): string {
  const lines = text.split("\n");
  for (let header = lines.length - 1; header >= 0; header -= 1) {
    const name = tableName(lines[header]!, prefix);
    if (name === null || !names.includes(name)) continue;
    const end = blockEnd(lines, header);
    const body = lines.slice(header + 1, end).filter((line) => !ENABLED_LINE.test(line));
    lines.splice(header + 1, end - header - 1, `enabled = ${enabled}`, ...body);
  }
  return lines.join("\n");
}

const SKILL_RULE_HEADER = /^\s*\[\[skills\.config\]\]\s*(#.*)?$/;

function skillRuleName(lines: ReadonlyArray<string>): string | null {
  for (const line of lines) {
    const match = /^\s*name\s*=\s*"((?:[^"\\]|\\.)*)"/.exec(line);
    if (match) return JSON.parse(`"${match[1]}"`) as string;
  }
  return null;
}

/** Skills a `[[skills.config]]` rule turns off by name. */
export function codexDisabledSkills(text: string): Set<string> {
  const lines = text.split("\n");
  const disabled = new Set<string>();
  lines.forEach((line, header) => {
    if (!SKILL_RULE_HEADER.test(line)) return;
    const body = lines.slice(header + 1, blockEnd(lines, header));
    const name = skillRuleName(body);
    const off = body.some((entry) => ENABLED_LINE.exec(entry)?.[1] === "false");
    if (name !== null && off) disabled.add(name);
  });
  return disabled;
}

export function setCodexSkillEnabled(text: string, name: string, enabled: boolean): string {
  const lines = text.split("\n");
  for (let header = lines.length - 1; header >= 0; header -= 1) {
    if (!SKILL_RULE_HEADER.test(lines[header]!)) continue;
    const end = blockEnd(lines, header);
    if (skillRuleName(lines.slice(header + 1, end)) === name) lines.splice(header, end - header);
  }
  const kept = lines.join("\n").replace(/\n+$/, "");
  if (enabled) return `${kept}\n`;
  return `${kept}\n\n[[skills.config]]\nname = ${JSON.stringify(name)}\nenabled = false\n`;
}

export function withSkillOverride(settings: Json, name: string, enabled: boolean): Json {
  const overrides = { ...(isRecord(settings.skillOverrides) ? settings.skillOverrides : {}) };
  if (enabled) delete overrides[name];
  else overrides[name] = "off";
  const { skillOverrides: _, ...rest } = settings;
  return Object.keys(overrides).length === 0 ? rest : { ...rest, skillOverrides: overrides };
}

export function withPluginsEnabled(
  settings: Json,
  keys: ReadonlyArray<string>,
  enabled: boolean,
): Json {
  const plugins = { ...(isRecord(settings.enabledPlugins) ? settings.enabledPlugins : {}) };
  for (const key of keys) plugins[key] = enabled;
  return { ...settings, enabledPlugins: plugins };
}

/** Moves one entry of `from[field]` into `to[field]`; Claude has no off switch for a user-scoped server. */
export function moveEntry(from: Json, to: Json, field: string, name: string): [Json, Json] {
  const source = { ...(isRecord(from[field]) ? from[field] : {}) };
  if (!Object.hasOwn(source, name)) return [from, to];
  const target = { ...(isRecord(to[field]) ? to[field] : {}), [name]: source[name] };
  delete source[name];
  return [
    { ...from, [field]: source },
    { ...to, [field]: target },
  ];
}

export function withMcpDisabled(config: Json, name: string, enabled: boolean): Json {
  const servers = { ...(isRecord(config.mcpServers) ? config.mcpServers : {}) };
  const server = servers[name];
  if (!isRecord(server)) return config;
  const { disabled: _, ...rest } = server;
  servers[name] = enabled ? rest : { ...rest, disabled: true };
  return { ...config, mcpServers: servers };
}

const pluginShortName = (key: string) => key.split("@")[0] ?? key;

export const readText = Effect.fn("VibeBossCapabilities.readText")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readFileString(file).pipe(Effect.option);
});

const parseJson = (text: string): Json | null => {
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
};

export const readJson = Effect.fn("VibeBossCapabilities.readJson")(function* (file: string) {
  const text = yield* readText(file);
  return Option.isNone(text) ? {} : (parseJson(text.value) ?? {});
});

export const listDirNames = Effect.fn("VibeBossCapabilities.listDirNames")(function* (dir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const names = yield* fs.readDirectory(dir).pipe(Effect.orElseSucceed(() => []));
  const dirs: Array<string> = [];
  for (const name of names) {
    if (name.startsWith(".")) continue;
    const info = yield* fs.stat(path.join(dir, name)).pipe(Effect.option);
    if (Option.isSome(info) && info.value.type === "Directory") dirs.push(name);
  }
  return dirs;
});

const cachedDirectoryNames = Cache.make({ lookup: listDirNames, capacity: Infinity }).pipe(
  Effect.map((cache) => (dir: string) => Cache.get(cache, dir)),
);

interface SkillFile {
  readonly name: string;
  readonly text: string | null;
}

const listSkills = Effect.fn("VibeBossCapabilities.listSkills")(function* (
  dirs: ReadonlyArray<string>,
  directoryNames: typeof listDirNames,
) {
  const path = yield* Path.Path;
  const skills: Array<SkillFile> = [];
  for (const dir of dirs) {
    for (const name of yield* directoryNames(dir)) {
      if (skills.some((skill) => skill.name === name)) continue;
      const text = yield* readText(path.join(dir, name, "SKILL.md"));
      if (Option.isSome(text)) skills.push({ name, text: text.value });
    }
  }
  return skills;
});

const skillTokens = (skill: SkillFile) =>
  estimateTextTokens(skill.text === null ? skill.name : (skillSummary(skill.text) ?? skill.name));

const mcpToolsFile = (path: Path.Path, stateDir: string) =>
  path.join(stateDir, "vibeboss", "mcp-tools.json");

const jsonText = (json: Json) => `${JSON.stringify(json, null, 2)}\n`;

/** Remembers how many tools each MCP server offered in a live session, to estimate its cost later. */
export const recordMcpToolCounts = Effect.fn("VibeBossCapabilities.recordMcpToolCounts")(function* (
  stateDir: string,
  kind: VibeBossAgentKind,
  counts: Record<string, number>,
  isCurrent: () => boolean = () => true,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (Object.keys(counts).length === 0) return;
  const file = path.resolve(mcpToolsFile(path, stateDir));
  yield* withWorkspaceLease(
    file,
    Effect.scoped(
      Effect.gen(function* () {
        if (!isCurrent()) return;
        const previous = yield* fs
          .readFileString(file)
          .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed("")));
        const current = parseJson(previous) ?? {};
        const saved = isRecord(current[kind]) ? current[kind] : {};
        if (Object.entries(counts).every(([name, count]) => saved[name] === count)) return;
        const directory = path.dirname(file);
        yield* fs.makeDirectory(directory, { recursive: true });
        const temp = yield* fs.makeTempFileScoped({ directory, prefix: ".mcp-tools-" });
        yield* fs.writeFileString(temp, jsonText({ ...current, [kind]: { ...saved, ...counts } }));
        if (isCurrent()) yield* fs.rename(temp, file);
      }),
    ),
  );
});

interface Entry {
  readonly section: VibeBossCapabilitySection;
  readonly name: string;
  readonly install: VibeBossNativeCapabilityInstall;
  readonly content?: string | null;
}

const entry = (
  section: VibeBossCapabilitySection,
  name: string,
  kind: VibeBossAgentKind,
  enabled: boolean,
  tokens: number | null,
  editable: boolean,
  content?: string | null,
): Entry => ({
  section,
  name,
  install: { kind, enabled, tokens, editable },
  ...(content === undefined ? {} : { content }),
});

export const homes = Effect.gen(function* () {
  const { home, claude, codex } = yield* agentHomes;
  const paths = yield* resolvePaths;
  const path = yield* Path.Path;
  const gemini = path.join(home, ".gemini");
  const skillDirs = {
    claude: [path.join(claude, "skills")],
    codex: [path.join(home, ".agents", "skills"), path.join(codex, "skills")],
    agy: [
      path.join(gemini, "antigravity-cli", "skills"),
      path.join(gemini, "skills"),
      path.join(gemini, "config", "skills"),
    ],
  } satisfies Record<VibeBossAgentKind, ReadonlyArray<string>>;
  if (paths.previewOnly) {
    for (const kind of KINDS) {
      skillDirs[kind] = skillDirs[kind].map((_, i) =>
        path.join(paths.dir, "preview", kind, i ? "skills-" + i : "skills"),
      );
    }
  }
  return {
    home,
    claude,
    codex,
    gemini,
    skillDirs,
    claudeJson: path.join(home, ".claude.json"),
    claudeSettings: path.join(claude, "settings.json"),
    claudePlugins: path.join(claude, "plugins", "installed_plugins.json"),
    codexConfig: path.join(codex, "config.toml"),
    agyMcp: path.join(gemini, "config", "mcp_config.json"),
    parked: path.join(paths.dir, "parked-mcp.json"),
    mcpTools: mcpToolsFile(path, path.dirname(paths.dir)),
    backupsDir: path.join(paths.backupsDir, "capabilities"),
    previewOnly: paths.previewOnly,
  };
});

export type Homes = Effect.Success<typeof homes>;

/** Claude plugin keys (`name@marketplace`) with where each is installed. */
function claudePluginInstalls(json: Json): Array<{ key: string; installPath: string | null }> {
  const plugins = isRecord(json.plugins) ? json.plugins : json;
  return Object.entries(plugins)
    .filter(([key]) => key !== "version")
    .map(([key, value]) => {
      const first: unknown = Array.isArray(value) ? value[0] : value;
      const installPath =
        isRecord(first) && typeof first.installPath === "string" ? first.installPath : null;
      return { key, installPath };
    });
}

const cachedMcpTokens = (counts: Json, kind: VibeBossAgentKind, name: string) => {
  const agent = counts[kind];
  const count = isRecord(agent) ? agent[name] : null;
  return typeof count === "number" ? count * TOKENS_PER_MCP_TOOL : null;
};

const claudeEntries = Effect.fn("VibeBossCapabilities.claudeEntries")(function* (
  h: Homes,
  counts: Json,
  directoryNames: typeof listDirNames,
) {
  const path = yield* Path.Path;
  const settings = yield* readJson(h.claudeSettings);
  const overrides = isRecord(settings.skillOverrides) ? settings.skillOverrides : {};
  const entries: Array<Entry> = [];
  for (const skill of yield* listSkills(h.skillDirs.claude, directoryNames)) {
    const on = overrides[skill.name] !== "off";
    entries.push(entry("skills", skill.name, "claude", on, skillTokens(skill), true, skill.text));
  }
  const active = yield* readJson(h.claudeJson);
  const parked = yield* readJson(h.parked);
  for (const [servers, on] of [
    [active.mcpServers, true],
    [isRecord(parked.claude) ? parked.claude.mcpServers : undefined, false],
  ] as const) {
    for (const name of Object.keys(isRecord(servers) ? servers : {})) {
      entries.push(
        entry("mcpServers", name, "claude", on, cachedMcpTokens(counts, "claude", name), true),
      );
    }
  }
  const enabledPlugins = isRecord(settings.enabledPlugins) ? settings.enabledPlugins : {};
  for (const plugin of claudePluginInstalls(yield* readJson(h.claudePlugins))) {
    const skills =
      plugin.installPath === null
        ? null
        : yield* listSkills([path.join(plugin.installPath, "skills")], directoryNames);
    const tokens = skills === null ? null : skills.reduce((sum, s) => sum + skillTokens(s), 0);
    const on = enabledPlugins[plugin.key] !== false;
    entries.push(entry("plugins", pluginShortName(plugin.key), "claude", on, tokens, true));
  }
  return entries;
});

const codexEntries = Effect.fn("VibeBossCapabilities.codexEntries")(function* (
  h: Homes,
  counts: Json,
  directoryNames: typeof listDirNames,
) {
  const config = Option.getOrElse(yield* readText(h.codexConfig), () => "");
  const disabled = codexDisabledSkills(config);
  const entries: Array<Entry> = [];
  for (const skill of yield* listSkills(h.skillDirs.codex, directoryNames)) {
    const on = !disabled.has(skill.name);
    entries.push(entry("skills", skill.name, "codex", on, skillTokens(skill), true, skill.text));
  }
  for (const name of tomlTableNames(config, "mcp_servers")) {
    const on = tomlTableEnabled(config, "mcp_servers", name);
    entries.push(
      entry("mcpServers", name, "codex", on, cachedMcpTokens(counts, "codex", name), true),
    );
  }
  for (const key of tomlTableNames(config, "plugins")) {
    const on = tomlTableEnabled(config, "plugins", key);
    entries.push(entry("plugins", pluginShortName(key), "codex", on, null, true));
  }
  return entries;
});

const agyMcpTokens = Effect.fn("VibeBossCapabilities.agyMcpTokens")(
  function* (root: string, name: string, server: unknown) {
    const path = yield* Path.Path;
    const fs = yield* FileSystem.FileSystem;
    const dir = path.join(root, name);
    if (!name || name === "." || name === ".." || /[/\\]/.test(name) || path.dirname(dir) !== root)
      return null;
    if ((yield* fs.lstat(dir)).type !== "Directory") return null;
    const tools = (yield* fs.readDirectoryEntries(dir)).filter(
      (file) => file.type === "File" && file.name.length > 5 && file.name.endsWith(".json"),
    );
    if (tools.length === 0) return null;
    const { enabledTools, disabledTools } = isRecord(server) ? server : {};
    return (
      tools.filter((file) => {
        const tool = file.name.slice(0, -5);
        return (
          (!Array.isArray(enabledTools) || enabledTools.includes(tool)) &&
          (!Array.isArray(disabledTools) || !disabledTools.includes(tool))
        );
      }).length * TOKENS_PER_MCP_TOOL
    );
  },
  Effect.orElseSucceed(() => null),
);

const agyEntries = Effect.fn("VibeBossCapabilities.agyEntries")(function* (
  h: Homes,
  directoryNames: typeof listDirNames,
) {
  const path = yield* Path.Path;
  const entries: Array<Entry> = [];
  for (const skill of yield* listSkills(h.skillDirs.agy, directoryNames)) {
    entries.push(entry("skills", skill.name, "agy", true, skillTokens(skill), false, skill.text));
  }
  const mcp = yield* readJson(h.agyMcp);
  const root = path.join(h.gemini, "antigravity-cli", "mcp");
  const fs = yield* FileSystem.FileSystem;
  const hasCache = yield* fs.lstat(root).pipe(
    Effect.map((info) => info.type === "Directory"),
    Effect.orElseSucceed(() => false),
  );
  for (const [name, server] of Object.entries(isRecord(mcp.mcpServers) ? mcp.mcpServers : {})) {
    const on = !(isRecord(server) && server.disabled === true);
    const tokens = hasCache ? yield* agyMcpTokens(root, name, server) : null;
    entries.push(entry("mcpServers", name, "agy", on, tokens, true));
  }
  for (const name of yield* directoryNames(path.join(h.gemini, "config", "plugins"))) {
    entries.push(entry("plugins", name, "agy", true, null, false));
  }
  return entries;
});

export function mergeEntries(entries: ReadonlyArray<Entry>): VibeBossCapabilities {
  const section = (key: VibeBossCapabilitySection): Array<VibeBossCapability> => {
    const byName = new Map<string, Array<Entry>>();
    for (const item of entries) {
      if (item.section !== key) continue;
      const list = byName.get(item.name) ?? [];
      if (!list.some((other) => other.install.kind === item.install.kind)) list.push(item);
      byName.set(item.name, list);
    }
    return [...byName.entries()]
      .map(([name, list]) => {
        const installs = KINDS.flatMap((kind) =>
          list.filter((item) => item.install.kind === kind).map((item) => item.install),
        );
        const contents = new Set(
          list.flatMap((item) => (item.content == null ? [] : [item.content.trim()])),
        );
        return {
          name,
          kinds: installs.map((install) => install.kind),
          differs: contents.size > 1,
          installs,
        };
      })
      .toSorted((left, right) => left.name.localeCompare(right.name));
  };
  return {
    skills: section("skills"),
    mcpServers: section("mcpServers"),
    plugins: section("plugins"),
  };
}

/** What each agent has installed, whether it is on, and roughly what it costs in context. */
export const listCapabilities = Effect.fn("VibeBossCapabilities.list")(function* () {
  const h = yield* homes;
  const counts = yield* readJson(h.mcpTools);
  const directoryNames = yield* cachedDirectoryNames;
  const result = mergeEntries([
    ...(yield* claudeEntries(h, counts, directoryNames)),
    ...(yield* codexEntries(h, counts, directoryNames)),
    ...(yield* agyEntries(h, directoryNames)),
  ]);
  return {
    ...result,
    skills: [
      ...availableGuides.map((name) => ({
        name,
        builtin: true,
        kinds: [],
        differs: false,
        installs: [],
      })),
      ...result.skills,
    ],
  };
});

export const writeWithBackup = Effect.fn("VibeBossCapabilities.writeWithBackup")(function* (
  h: Homes,
  file: string,
  text: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const current = yield* readText(file);
  if (Option.isSome(current) && current.value === text) return;
  if (Option.isSome(current)) {
    const stamp = DateTime.formatIso(yield* DateTime.now).replaceAll(":", "-");
    const backup = path.join(h.backupsDir, stamp, path.basename(file));
    yield* fs.makeDirectory(path.dirname(backup), { recursive: true });
    yield* fs.writeFileString(backup, current.value);
  }
  yield* fs.makeDirectory(path.dirname(file), { recursive: true });
  yield* fs.writeFileString(file, text);
});

export const writeJson = (h: Homes, file: string, json: Json) =>
  writeWithBackup(h, file, jsonText(json));

/** Fails rather than overwrite a config file VibeBoss cannot parse. */
export const readJsonStrict = Effect.fn("VibeBossCapabilities.readJsonStrict")(function* (
  file: string,
) {
  const text = yield* readText(file);
  if (Option.isNone(text) || text.value.trim() === "") return {};
  const json = parseJson(text.value);
  if (json === null) return yield* fail(`${file} 不是有效的 JSON，没有改动`)();
  return json;
});

type NativeWrite = Extract<VibeBossSetCapabilityInput, { kind: VibeBossAgentKind }>;

const setClaude = Effect.fn("VibeBossCapabilities.setClaude")(function* (
  h: Homes,
  input: NativeWrite,
) {
  if (input.section === "skills") {
    const settings = yield* readJsonStrict(h.claudeSettings);
    yield* writeJson(h, h.claudeSettings, withSkillOverride(settings, input.name, input.enabled));
    return;
  }
  if (input.section === "plugins") {
    const keys = claudePluginInstalls(yield* readJson(h.claudePlugins))
      .map((plugin) => plugin.key)
      .filter((key) => pluginShortName(key) === input.name);
    const settings = yield* readJsonStrict(h.claudeSettings);
    yield* writeJson(h, h.claudeSettings, withPluginsEnabled(settings, keys, input.enabled));
    return;
  }
  const active = yield* readJsonStrict(h.claudeJson);
  const parkedFile = yield* readJsonStrict(h.parked);
  const parked = isRecord(parkedFile.claude) ? parkedFile.claude : {};
  const [nextActive, nextParked] = input.enabled
    ? moveEntry(parked, active, "mcpServers", input.name).reverse()
    : moveEntry(active, parked, "mcpServers", input.name);
  // Park first: a crash between the two writes leaves the server in both places, never in neither.
  yield* writeJson(h, h.parked, { ...parkedFile, claude: nextParked });
  yield* writeJson(h, h.claudeJson, nextActive!);
});

const setCodex = Effect.fn("VibeBossCapabilities.setCodex")(function* (
  h: Homes,
  input: NativeWrite,
) {
  const config = Option.getOrElse(yield* readText(h.codexConfig), () => "");
  const next =
    input.section === "skills"
      ? setCodexSkillEnabled(config, input.name, input.enabled)
      : input.section === "mcpServers"
        ? setTomlTableEnabled(config, "mcp_servers", [input.name], input.enabled)
        : setTomlTableEnabled(
            config,
            "plugins",
            tomlTableNames(config, "plugins").filter((key) => pluginShortName(key) === input.name),
            input.enabled,
          );
  yield* writeWithBackup(h, h.codexConfig, next);
});

const setAgy = Effect.fn("VibeBossCapabilities.setAgy")(function* (h: Homes, input: NativeWrite) {
  if (input.section !== "mcpServers") {
    return yield* fail("Antigravity 的技能和插件在它自己的设置里开关")();
  }
  const config = yield* readJsonStrict(h.agyMcp);
  yield* writeJson(h, h.agyMcp, withMcpDisabled(config, input.name, input.enabled));
});

/** Turns one item on or off in the agent's own config, backing up the file first. */
export const setCapability = Effect.fn("VibeBossCapabilities.set")(function* (input: NativeWrite) {
  const h = yield* homes;
  // Dev servers must never touch the developer's real agent configs.
  if (h.previewOnly) return yield* fail("开发模式不改智能体的真实配置")();
  const write =
    input.kind === "claude"
      ? setClaude(h, input)
      : input.kind === "codex"
        ? setCodex(h, input)
        : setAgy(h, input);
  yield* write.pipe(
    Effect.mapError((cause) => (isVibeBossError(cause) ? cause : fail("改智能体配置失败")(cause))),
  );
  return yield* listCapabilities();
});

// WebSocket connections to the same host share adapter caches and write locks.
type CapabilitySettings = Pick<ServerSettingsService["Service"], "getSettings">;
const adaptersBySettings = new WeakMap<
  CapabilitySettings,
  ReturnType<typeof makeInstanceCapabilities>
>();

export function capabilityAccess(
  settings: CapabilitySettings,
  registry: Pick<ProviderRegistry["Service"], "getProviders">,
  delistedSkills: Effect.Effect<readonly MarketDelistedSkill[]> = Effect.succeed([]),
) {
  let instances = adaptersBySettings.get(settings);
  if (!instances) {
    instances = makeInstanceCapabilities(
      settings.getSettings.pipe(Effect.mapError(() => fail("读取智能体设置失败")())),
      registry.getProviders,
    );
    adaptersBySettings.set(settings, instances);
  }
  const adapters = instances;
  return {
    list: (input: VibeBossListCapabilitiesInput) =>
      input.instanceId === undefined
        ? Effect.gen(function* () {
            const result = yield* listCapabilities();
            const delisted = yield* delistedSkills;
            const native = delisted.filter(Schema.is(VibeBossDelistedSkill));
            return {
              ...result,
              ...(native.length ? { delistedSkills: native } : {}),
              ...(input.targetVersion === 2 ? { marketDelistedSkills: delisted } : {}),
            };
          })
        : adapters.list(input.instanceId),
    set: (input: VibeBossSetCapabilityInput) =>
      input.instanceId === undefined ? setCapability(input) : adapters.set(input),
  };
}
