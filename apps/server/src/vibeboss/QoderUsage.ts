import type { Daemon, UsageInfo } from "@qoder-ai/qoder-agent-sdk";
import type {
  ProviderInstanceConfig,
  ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import type { VibeBossPlanUsageSnapshot } from "@t3tools/contracts/vibebossPlanUsage";
import { acpRegistryManagedBinaryDirectories } from "@t3tools/provider-acp-registry/server/AcpRegistrySupport";
import { SecretResolver } from "@t3tools/secret-provider-core/server/SecretResolver";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveCommandPath } from "@t3tools/shared/shell";
import { npmNodeShimScript } from "@t3tools/shared/VibeBossNpmNodeShim";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import { ServerConfig } from "../config.ts";
import { requireSettingsSecret } from "../secrets/settingsSecretValue.ts";
import { makeCachedPlan } from "./PlanUsageCache.ts";
import { isPercent, planEnvironment, record } from "./PlanUsageHttp.ts";

type Brand = "qoder" | "qoder-cn";
type Result = Omit<VibeBossPlanUsageSnapshot, "checkedAt">;
type Status = Result["status"];
const empty = (status: Status): Result => ({ status, windows: [] });
const valid = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0;
export function qoderReading(info: UsageInfo | null): Result {
  // getUsageInfo() can drop the upstream error and return only session stats.
  // Neither a missing bucket nor an account type establishes a subscription status.
  if (info === null) return empty("invalid_data");
  const windows: Result["windows"][number][] = [];
  for (const id of ["userQuota", "addOnQuota", "orgResourcePackage"] as const) {
    const bucket = info[id];
    if (bucket === undefined) continue;
    if (id === "orgResourcePackage" && info.orgResourcePackage?.available === false) continue;
    const cap = id === "orgResourcePackage" ? info.orgResourcePackage?.cap : info[id]?.total;
    const { used, remaining, percentage } = bucket;
    if (cap === 0 && !used && !remaining) continue;
    if (
      (cap !== undefined && !valid(cap)) ||
      (used !== undefined && !valid(used)) ||
      (remaining !== undefined && !valid(remaining))
    )
      return empty("invalid_data");
    const usedPercent = percentage ?? (cap && valid(used) ? (used / cap) * 100 : undefined);
    if (!isPercent(usedPercent)) return empty("invalid_data");
    windows.push({
      id,
      kind: "other",
      label: id,
      usedPercent,
      ...(valid(used) && valid(remaining) ? { credits: { used, remaining } } : {}),
    });
  }
  if (!windows.length) return empty("invalid_data");
  const expiry = info.expiresAt;
  if (expiry === undefined || expiry === 0) return { status: "ok", windows };
  if (!Number.isSafeInteger(expiry) || expiry < 1_000_000_000_000 || expiry > 8_640_000_000_000_000)
    return empty("invalid_data");
  return { status: "ok", windows, expiresAt: DateTime.formatIso(DateTime.makeUnsafe(expiry)) };
}

// Catalog.resolve can install or update a missing distribution. Only consume existing installs here.
const executable = Effect.fn("QoderUsage.executable")(function* (
  brand: Brand,
  instance: ProviderInstanceConfig,
  env: NodeJS.ProcessEnv,
) {
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const platform = yield* HostProcess.Platform;
  const command = brand === "qoder" ? "qodercli" : "qoderclicn";
  const override = record(instance.config).commandPath;
  let target: string | null;
  if (brand === "qoder" && !override) {
    const config = yield* ServerConfig;
    const toolsDir = path.join(config.baseDir, "tools");
    const bins = yield* acpRegistryManagedBinaryDirectories({
      cacheDir: config.providerStatusCacheDir,
      toolsDir,
      platform,
      architecture: yield* HostProcess.Architecture,
    });
    const matches = bins.filter(
      (bin) => path.relative(toolsDir, bin).split(path.sep)[0] === "qoder",
    );
    target =
      matches.length === 1
        ? yield* resolveCommandPath(path.join(matches[0]!, command), { env })
        : null;
  } else {
    const name = brand === "qoder" && typeof override === "string" ? override.trim() : "qodercn";
    if (
      ![command, brand === "qoder" ? "qoder" : "qodercn"].includes(
        path.basename(name).replace(/\.(cmd|exe)$/iu, ""),
      )
    )
      return yield* Effect.fail("update_cli" as const);
    const entry = yield* resolveCommandPath(name, { env });
    if (!entry) return yield* Effect.fail("not_installed" as const);
    target = yield* resolveCommandPath(path.join(path.dirname(entry), command), { env });
    if (
      !target &&
      brand === "qoder-cn" &&
      entry === path.join(env.HOME ?? "", ".qoder-cn", "entry", "qodercn")
    )
      target = yield* resolveCommandPath(command, { env });
  }
  if (!target || !path.isAbsolute(target)) return yield* Effect.fail("not_installed" as const);
  if (platform === "win32" && target.toLowerCase().endsWith(".cmd")) {
    const script = npmNodeShimScript(
      yield* fs.readFileString(target).pipe(Effect.orElseSucceed(() => "")),
    );
    if (!script || path.basename(script) !== command + ".js")
      return yield* Effect.fail("update_cli" as const);
    return path.join(path.dirname(target), script);
  }
  return yield* fs.realPath(target).pipe(Effect.mapError(() => "not_installed" as const));
});

function classify(cause: unknown, pat: boolean): Status {
  const code = record(cause).code;
  if (code === "ENOENT") return "not_installed";
  if (
    code === "DAEMON_PROTOCOL_ERROR" &&
    cause instanceof Error &&
    cause.message.startsWith("daemon is missing required capability: ")
  )
    return "update_cli";
  const reason = String(code) + " " + (cause instanceof Error ? cause.message : "");
  if (/timeout|timed out/iu.test(reason)) return "timeout";
  if (/invalid (?:response|payload)|malformed|protocol_error/iu.test(reason)) return "invalid_data";
  if (/expired|unauthorized|auth_failed|invalid.token|authentication required|401/iu.test(reason))
    return pat ? "invalid_token" : "expired";
  return "failed";
}

const probe = Effect.fn("QoderUsage.probe")(function* (
  instance: ProviderInstanceConfig,
  brand: Brand,
) {
  const env = yield* planEnvironment(instance);
  const path = yield* Path.Path;
  const windows = (yield* HostProcess.Platform) === "win32";
  const home = env(windows ? "USERPROFILE" : "HOME") ?? (yield* HostProcess.HomeDirectory);
  const prefix = brand === "qoder" ? "QODER" : "QODERCN";
  const configDir =
    env(prefix + "_CONFIG_DIR") ||
    path.join(env(prefix + "_CLI_HOME") || home, env(prefix + "_CONFIG_DIR_NAME") || "." + brand);
  if (!path.isAbsolute(configDir)) return yield* Effect.fail("invalid_data" as const);
  const child: NodeJS.ProcessEnv = {};
  for (const key of [
    "PATH",
    "HOME",
    "USERPROFILE",
    "SystemRoot",
    "APPDATA",
    "LOCALAPPDATA",
    "PATHEXT",
    "TEMP",
    "TMP",
    "TMPDIR",
    "LANG",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "NO_PROXY",
    "http_proxy",
    "https_proxy",
    "no_proxy",
    "NODE_EXTRA_CA_CERTS",
  ]) {
    const value = env(key);
    if (value) child[key] = value;
  }
  // Both official CLIs add local-file patterns to XDG_CONFIG_HOME/git/ignore at startup.
  child.XDG_CONFIG_HOME = path.join(configDir, ".config");
  child[prefix + "_CONFIG_DIR"] = configDir;
  const cli = yield* executable(brand, instance, child);
  const key = prefix + "_PERSONAL_ACCESS_TOKEN";
  const variable = instance.environment?.findLast(
    (v) => (windows ? v.name.toUpperCase() : v.name) === key,
  );
  const token = variable
    ? yield* requireSettingsSecret(yield* SecretResolver, variable.value).pipe(
        Effect.mapError(() => "invalid_token" as const),
      )
    : env(key);
  if (variable && !token?.trim()) return yield* Effect.fail("invalid_token" as const);
  const start = Effect.tryPromise({
    try: async (): Promise<
      Pick<Daemon, "supportsCapability" | "auth" | "getUsageInfo" | "stop">
    > => {
      const sdk =
        brand === "qoder"
          ? await import("@qoder-ai/qoder-agent-sdk")
          : await import("@qodercn-ai/qodercn-agent-sdk");
      return sdk.startDaemon({
        launchMode: "process",
        pathToQoderCLIExecutable: cli,
        initializeTimeoutMs: 5000,
        env: child,
        auth: token ? sdk.accessToken(token) : sdk.qodercliAuth(),
        // A callback alone still creates a diagnostic file in the server's default profile.
        debug: true,
        stderr: () => {},
      });
    },
    catch: (cause) => classify(cause, Boolean(token)),
  });
  return yield* Effect.acquireUseRelease(
    start,
    (daemon) =>
      Effect.tryPromise({
        try: async () => {
          if (!daemon.supportsCapability("daemon_queries_v1")) return empty("update_cli");
          if (!(await daemon.auth())) return empty(token ? "invalid_token" : "not_authenticated");
          return qoderReading(await daemon.getUsageInfo());
        },
        catch: (cause) => classify(cause, Boolean(token)),
      }),
    (daemon) =>
      Effect.tryPromise({ try: () => daemon.stop(), catch: () => "failed" as const }).pipe(
        Effect.ignore,
      ),
  );
});

export const make = Effect.gen(function* () {
  const services = yield* Effect.context<
    ServerConfig | FileSystem.FileSystem | Path.Path | SecretResolver | Scope.Scope
  >();
  type Read = (fresh?: boolean) => Effect.Effect<VibeBossPlanUsageSnapshot>;
  // Saving a sibling grant rebuilds every settings object, even while another page is querying.
  const cache = new Map<ProviderInstanceId, { instance: ProviderInstanceConfig; read: Read }>();
  return Effect.fn("QoderUsage.read")(function* (
    id: ProviderInstanceId,
    instance: ProviderInstanceConfig,
    brand: Brand,
    fresh = false,
  ) {
    const previous = cache.get(id);
    if (previous && Equal.equals(previous.instance, instance)) return yield* previous.read(fresh);

    const task = probe(instance, brand).pipe(
      Effect.provideContext(services),
      Effect.withTracerEnabled(false),
      Effect.timeout("10 seconds"),
      Effect.catch((reason) =>
        Effect.succeed(empty(typeof reason === "string" ? reason : "timeout")),
      ),
    );
    const read = yield* makeCachedPlan(task).pipe(Effect.provideContext(services));
    cache.set(id, { instance, read });
    return yield* read(fresh);
  });
});
