// @effect-diagnostics nodeBuiltinImport:off -- capability adapters are local executables.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import {
  AcpLocalCapabilitiesCommand,
  estimateTextTokens,
  resolveProviderInstanceEnabled,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
  type VibeBossCapabilities,
  type VibeBossCapability,
  type VibeBossCapabilitySection,
  VibeBossError,
  type VibeBossSetCapabilityInput,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { resolvePaths } from "./VibeBoss.ts";

type InstanceWrite = Extract<VibeBossSetCapabilityInput, { instanceId: ProviderInstanceId }>;
type Command = typeof AcpLocalCapabilitiesCommand.Type;
const error = (detail: string) => new VibeBossError({ detail });

const rowText = Schema.NonEmptyString.check(Schema.isMaxLength(512));
const row = Schema.Struct({
  id: rowText,
  name: rowText,
  description: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(16_384))),
  enabled: Schema.Boolean,
  editable: Schema.optionalKey(Schema.Boolean),
  effectiveEnabled: Schema.optionalKey(Schema.Boolean),
  toolCount: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100_000 })),
  ),
});
type Row = typeof row.Type;
const section = Schema.Array(row).check(
  Schema.isMaxLength(4096),
  Schema.makeFilter((rows) => new Set(rows.map((item) => item.id)).size === rows.length),
);
const catalog = Schema.Struct({
  skills: Schema.optionalKey(section),
  mcpServers: Schema.optionalKey(section),
  plugins: Schema.optionalKey(section),
});
type Catalog = typeof catalog.Type;
const decodeCatalog = Schema.decodeUnknownEffect(Schema.fromJsonString(catalog));
const isCommand = Schema.is(AcpLocalCapabilitiesCommand);
const exec = NodeUtil.promisify(NodeChildProcess.execFile);

const runAdapter = (command: Command, args: ReadonlyArray<string>) =>
  Effect.tryPromise({
    try: async (signal) =>
      (
        await exec(command[0], [...command.slice(1), ...args], {
          signal,
          killSignal: "SIGKILL",
          maxBuffer: 1024 * 1024,
          windowsHide: true,
          shell: false,
        })
      ).stdout,
    catch: () => error("智能体的能力命令执行失败"),
  });

type Provider = Pick<
  ServerProvider,
  "driver" | "enabled" | "instanceId" | "skills" | "slashCommands"
>;
type Settings = Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides">;

const doubaoCommands = new Set(["init", "review", "agent-new", "compact"]);

// Doubao advertises available skills and ordinary commands in the same ACP array.
// Its account workspace can corroborate an untagged id; installed files alone never add rows.
const doubaoManifestIds = Effect.tryPromise({
  try: async () => {
    const root = NodePath.join(
      NodeOS.homedir(),
      "Library/Application Support/doubao_cli/agent_mode",
    );
    const accounts = (await NodeFSP.readdir(root, { withFileTypes: true })).filter(
      (entry) => entry.isDirectory() && /^\d+$/.test(entry.name),
    );
    const names = new Set<string>();
    if (accounts.length !== 1) return names;
    const cwd = NodePath.join(root, accounts[0]!.name, "workspace");
    for await (const manifest of NodeFSP.glob([".skills/*/SKILL.md", ".user_skills/*/SKILL.md"], {
      cwd,
      withFileTypes: true,
    })) {
      if (manifest.isFile()) names.add(NodePath.basename(manifest.parentPath));
    }
    return names;
  },
  catch: () => error("读取豆包技能目录失败"),
}).pipe(Effect.orElseSucceed(() => new Set<string>()));

function decodeSkillId(name: string) {
  try {
    return decodeURIComponent(name);
  } catch {
    return undefined;
  }
}

const reportedSkills = Effect.fn("VibeBossInstanceCapabilities.reportedSkills")(function* (
  provider: Provider,
  doubao: boolean,
) {
  const skills = new Map<string, Row>();
  for (const skill of provider.skills) {
    skills.set(skill.name, {
      id: skill.name,
      name: skill.name,
      enabled: skill.enabled,
      ...(skill.description ? { description: skill.description } : {}),
    });
  }
  if (doubao && provider.slashCommands.length > 0) {
    const manifests = yield* doubaoManifestIds;
    for (const command of provider.slashCommands) {
      if (doubaoCommands.has(command.name)) continue;
      const tagged = command.name.startsWith("skill:");
      const id = decodeSkillId(tagged ? command.name.slice(6) : command.name);
      if (!id || skills.has(id) || (!tagged && !manifests.has(id))) continue;
      skills.set(id, {
        id,
        name: id,
        enabled: true,
        ...(command.description ? { description: command.description } : {}),
      });
    }
  }
  return [...skills.values()];
});

function capabilities(
  instanceId: ProviderInstanceId,
  source: Catalog,
  fallback: ReadonlyArray<Row>,
): VibeBossCapabilities {
  const items = (section: VibeBossCapabilitySection): VibeBossCapability[] =>
    (source[section] ?? (section === "skills" ? fallback : [])).map((item) => ({
      name: item.name,
      kinds: [],
      differs: false,
      installs: [
        {
          instanceId,
          id: item.id,
          enabled: item.enabled,
          effectiveEnabled: item.enabled && (item.effectiveEnabled ?? true),
          tokens:
            section === "skills"
              ? estimateTextTokens(item.name + "\n" + (item.description ?? ""))
              : section === "mcpServers" && item.toolCount !== undefined
                ? item.toolCount * 200
                : null,
          editable: item.editable ?? false,
        },
      ],
    }));
  return { skills: items("skills"), mcpServers: items("mcpServers"), plugins: items("plugins") };
}

interface AdapterState {
  readonly lock: Semaphore.Semaphore;
  // ServerSettingsService returns the same snapshot between configuration changes.
  catalogs: WeakMap<Settings, { command: Command; until: number; catalog: Catalog }>;
}

function sameCommand(left: Command | undefined, right: Command): boolean {
  return left?.length === right.length && right.every((arg, index) => arg === left[index]);
}

export function makeInstanceCapabilities(
  settings: Effect.Effect<Settings, VibeBossError>,
  providers: Effect.Effect<ReadonlyArray<Provider>>,
  run: typeof runAdapter = runAdapter,
) {
  const states = new Map<ProviderInstanceId, AdapterState>();
  const invalidate = (id: ProviderInstanceId) => {
    const state = states.get(id);
    if (state) state.catalogs = new WeakMap();
  };
  const resolve = Effect.fn("VibeBossInstanceCapabilities.resolve")(function* (
    id: ProviderInstanceId,
  ) {
    const config = yield* settings;
    const provider = (yield* providers).find((p) => p.instanceId === id && p.enabled);
    const entry = Object.hasOwn(config.providerInstances, id)
      ? config.providerInstances[id]
      : undefined;
    if (
      !provider ||
      (entry &&
        !resolveProviderInstanceEnabled(entry) &&
        !Object.values(config.projectSettingsOverrides).some(
          (o) => o?.providerInstances?.[id]?.enabled === true,
        ))
    ) {
      invalidate(id);
      return yield* error("智能体未启用或已移除");
    }
    const local =
      entry?.driver === "acpRegistry" &&
      provider.driver === entry.driver &&
      typeof entry.config === "object" &&
      entry.config !== null &&
      "source" in entry.config &&
      entry.config.source === "local"
        ? entry.config
        : undefined;
    const configured =
      local && "capabilitiesCommand" in local ? local.capabilitiesCommand : undefined;
    if (configured === undefined) invalidate(id);
    else if (!isCommand(configured)) {
      invalidate(id);
      return yield* error("智能体的能力命令配置无效");
    }
    const doubao =
      !!local &&
      "commandPath" in local &&
      typeof local.commandPath === "string" &&
      /(?:^|[/\\])doubao(?:\.exe|\.cmd)?$/i.test(local.commandPath.trim());
    return { command: configured, config, fallback: reportedSkills(provider, doubao) };
  });
  const invoke = (command: Command, args: string[]) =>
    run(command, args).pipe(
      Effect.timeout("20 seconds"),
      Effect.mapError(() => error("智能体的能力命令执行失败或超时")),
    );
  const read = (command: Command) =>
    invoke(command, ["list"]).pipe(
      Effect.flatMap((stdout) =>
        decodeCatalog(stdout).pipe(Effect.mapError(() => error("智能体返回的能力列表格式无效"))),
      ),
    );
  const access = Effect.fn("VibeBossInstanceCapabilities.access")(function* (
    id: ProviderInstanceId,
    write?: InstanceWrite,
  ) {
    const initial = yield* resolve(id);
    if (!initial.command) {
      if (write) return yield* error("这项能力只能在智能体中修改");
      return capabilities(id, {}, yield* initial.fallback);
    }
    let state = states.get(id);
    if (!state) {
      state = { lock: Semaphore.makeUnsafe(1), catalogs: new WeakMap() };
      states.set(id, state);
    }
    const adapter = state;
    return yield* adapter.lock.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* resolve(id);
        const command = current.command;
        if (!command) return yield* error("智能体的能力命令已变更");
        const now = yield* Clock.currentTimeMillis;
        const cached = adapter.catalogs.get(current.config);
        let items: Catalog;
        if (!write && cached && sameCommand(cached.command, command) && cached.until > now) {
          items = cached.catalog;
        } else {
          // A configuration change can invalidate this read while its command is running.
          // Only the captured cache gets its result, never a later configuration's cache.
          adapter.catalogs = new WeakMap();
          const catalogs = adapter.catalogs;
          items = yield* read(command);
          if (write) {
            const target = items[write.section]?.find((item) => item.id === write.id);
            if (!target?.editable) return yield* error("能力条目已移除或只读");
            if (!sameCommand((yield* resolve(id)).command, command))
              return yield* error("智能体的能力命令已变更");
            yield* invoke(command, ["set", write.section, write.id, write.enabled ? "on" : "off"]);
            items = yield* read(command);
            if (
              items[write.section]?.find((item) => item.id === write.id)?.enabled !== write.enabled
            ) {
              return yield* error("重新读取后，智能体的开关状态与请求不一致");
            }
          }
          catalogs.set(current.config, {
            command,
            catalog: items,
            until: (yield* Clock.currentTimeMillis) + 15_000,
          });
        }
        return capabilities(id, items, items.skills === undefined ? yield* current.fallback : []);
      }),
    );
  });
  return {
    list: (id: ProviderInstanceId) => access(id),
    set: Effect.fn("VibeBossInstanceCapabilities.set")(function* (input: InstanceWrite) {
      if ((yield* resolvePaths).previewOnly) return yield* error("开发模式不改智能体的真实配置");
      return yield* access(input.instanceId, input);
    }),
  };
}
