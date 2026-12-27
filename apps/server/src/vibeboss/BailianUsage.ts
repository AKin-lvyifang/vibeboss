// oxlint-disable effecttsgo/node-builtin-import -- the fixed local `bl` CLI lookup and launch use Node child_process and cross-platform path rules.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  type ServerProviderUsageWindow,
  type VibeBossBailianUsageErrorCode,
  type VibeBossBailianUsageInput,
  type VibeBossBailianUsageSnapshot,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { isExecutableFileWithNode } from "@t3tools/shared/shell";
import { npmNodeShimScript } from "@t3tools/shared/VibeBossNpmNodeShim";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const BAILIAN_BIN = "bl";
const BAILIAN_ARGS = ["usage", "token-plan", "--output", "json"] as const;
const BAILIAN_TIMEOUT_MS = 10_000;
const BAILIAN_MAX_BUFFER_BYTES = 256 * 1024;
const CACHE_TTL_MS = 5 * 60_000;
const MACOS_FALLBACK_DIRS = ["/opt/homebrew/bin", "/usr/local/bin"] as const;
const MAX_ISO_TIME_MS = 8_640_000_000_000_000;
const AUTH_FAILURE_PATTERN =
  /no console access token|not logged in|token expired|unauthorized|login required/iu;

export interface BailianExecOptions {
  readonly shell: false;
  readonly windowsHide?: boolean;
  readonly timeout: number;
  readonly maxBuffer: number;
}

export interface BailianProcessOutcome {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number | null;
  readonly errorCode: string | undefined;
  readonly errorName: string | undefined;
  readonly killed: boolean;
  readonly signal: NodeJS.Signals | null;
}

export interface BailianUsageHost {
  readonly platform: NodeJS.Platform;
  readonly env: NodeJS.ProcessEnv;
  readonly execPath: string;
  readonly electron: boolean;
  readonly isFile: (filePath: string) => Promise<boolean>;
  readonly isExecutableFile: (filePath: string) => Promise<boolean>;
  readonly readTextFile: (filePath: string) => Promise<string | undefined>;
  readonly execFile: (
    file: string,
    args: ReadonlyArray<string>,
    options: BailianExecOptions,
    signal: AbortSignal,
  ) => Promise<BailianProcessOutcome>;
}

export const BailianUsageHostRef = Context.Reference<BailianUsageHost | undefined>(
  "t3/vibeboss/BailianUsage/Host",
  { defaultValue: () => undefined },
);

type ProbeData = Pick<VibeBossBailianUsageSnapshot, "status" | "errorCode"> & {
  readonly windows?: readonly ServerProviderUsageWindow[];
};
type Reading = ProbeData & {
  readonly checkedAt: string;
  readonly windows: readonly ServerProviderUsageWindow[];
};

type LaunchResolution =
  | { readonly kind: "ready"; readonly launch: BailianLaunch }
  | { readonly kind: "not_installed" }
  | {
      readonly kind: "failed";
      readonly errorCode: "unsupported_shim" | "node_unavailable" | "cli_error";
    };

interface BailianLaunch {
  readonly file: string;
  readonly args: ReadonlyArray<string>;
  readonly options: BailianExecOptions;
}

const TokenPlanHeader = Schema.Struct({
  hasQuotaData: Schema.optional(Schema.Boolean),
});
const periods = [
  ["per5Hour", "session", "5h"],
  ["per1Week", "weekly", "Weekly"],
  ["per1Month", "monthly", "Monthly"],
] as const;
const decodeTokenPlanHeader = Schema.decodeUnknownOption(TokenPlanHeader);

const pathForPlatform = (platform: NodeJS.Platform) =>
  platform === "win32" ? NodePath.win32 : NodePath.posix;

const readEnvPath = (env: NodeJS.ProcessEnv): string => env.PATH ?? env.Path ?? env.path ?? "";

const readEnvValue = (env: NodeJS.ProcessEnv, name: string): string | undefined =>
  Object.entries(env).find(([key]) => key.toUpperCase() === name)?.[1];

const searchDirectories = (host: BailianUsageHost): ReadonlyArray<string> => {
  const path = pathForPlatform(host.platform);
  const delimiter = host.platform === "win32" ? ";" : ":";
  const directories: string[] = [];
  const seen = new Set<string>();
  const add = (directory: string) => {
    const normalized =
      host.platform === "win32" ? directory.trim().replace(/^"+|"+$/g, "") : directory;
    if (normalized.length === 0) return;
    const key = host.platform === "win32" ? normalized.toLowerCase() : normalized;
    if (seen.has(key)) return;
    seen.add(key);
    directories.push(normalized);
  };
  for (const entry of readEnvPath(host.env).split(delimiter)) add(entry);
  if (host.platform === "darwin") {
    for (const directory of MACOS_FALLBACK_DIRS) add(directory);
  } else if (host.platform === "win32") {
    const appData = readEnvValue(host.env, "APPDATA");
    if (appData) add(path.join(appData, "npm"));
  }
  return directories;
};

const hostIsFile = (host: BailianUsageHost, filePath: string) =>
  Effect.tryPromise({
    try: () => host.isFile(filePath),
    catch: () => undefined,
  }).pipe(
    Effect.match({
      onFailure: () => false,
      onSuccess: (found) => found,
    }),
  );

const hostIsExecutableFile = (host: BailianUsageHost, filePath: string) =>
  Effect.tryPromise({
    try: () => host.isExecutableFile(filePath),
    catch: () => undefined,
  }).pipe(
    Effect.match({
      onFailure: () => false,
      onSuccess: (executable) => executable,
    }),
  );

const hostReadTextFile = (host: BailianUsageHost, filePath: string) =>
  Effect.tryPromise({
    try: () => host.readTextFile(filePath),
    catch: () => undefined,
  }).pipe(
    Effect.match({
      onFailure: () => undefined,
      onSuccess: (text) => text,
    }),
  );

const outcomeFromError = (error: unknown): BailianProcessOutcome => {
  if (typeof error !== "object" || error === null) {
    return {
      stdout: "",
      stderr: "",
      exitCode: null,
      errorCode: undefined,
      errorName: undefined,
      killed: false,
      signal: null,
    };
  }
  const record = error as {
    readonly code?: unknown;
    readonly name?: unknown;
    readonly killed?: unknown;
    readonly signal?: unknown;
    readonly stdout?: unknown;
    readonly stderr?: unknown;
  };
  return {
    stdout: typeof record.stdout === "string" ? record.stdout : "",
    stderr: typeof record.stderr === "string" ? record.stderr : "",
    exitCode: typeof record.code === "number" ? record.code : null,
    errorCode: typeof record.code === "string" ? record.code : undefined,
    errorName: typeof record.name === "string" ? record.name : undefined,
    killed: record.killed === true,
    signal: typeof record.signal === "string" ? (record.signal as NodeJS.Signals) : null,
  };
};

const runBailianProcess = (host: BailianUsageHost, launch: BailianLaunch) =>
  Effect.tryPromise({
    try: (signal) => host.execFile(launch.file, launch.args, launch.options, signal),
    catch: (cause) => outcomeFromError(cause),
  }).pipe(
    Effect.match({
      onFailure: (outcome) => outcome,
      onSuccess: (outcome) => outcome,
    }),
  );

const failed = (errorCode: VibeBossBailianUsageErrorCode): ProbeData => ({
  status: "failed",
  errorCode,
});

const parseCliError = (
  text: string,
):
  | { readonly code?: number; readonly codeName?: string; readonly message?: string }
  | undefined => {
  const candidates = [text.trim()];
  const lines = text.split(/\r?\n/u);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]?.trim() ?? "";
    if (line.startsWith("{") && line.endsWith("}")) candidates.push(line);
  }
  for (const candidate of candidates) {
    if (candidate.length === 0) continue;
    let value: unknown;
    try {
      value = JSON.parse(candidate);
    } catch {
      continue;
    }
    if (typeof value !== "object" || value === null || Array.isArray(value)) continue;
    const record = value as Record<string, unknown>;
    const error = record.error;
    const detail =
      typeof error === "object" && error !== null && !Array.isArray(error)
        ? (error as Record<string, unknown>)
        : record;
    const rawCode = detail.code ?? detail.exitCode;
    const code =
      typeof rawCode === "number" && Number.isFinite(rawCode)
        ? rawCode
        : typeof rawCode === "string" && /^\d+$/u.test(rawCode)
          ? Number(rawCode)
          : undefined;
    const codeName =
      typeof rawCode === "string" && !/^\d+$/u.test(rawCode) ? rawCode.toUpperCase() : undefined;
    const message = typeof detail.message === "string" ? detail.message : undefined;
    if (code !== undefined || codeName !== undefined || message !== undefined) {
      return {
        ...(code === undefined ? {} : { code }),
        ...(codeName === undefined ? {} : { codeName }),
        ...(message === undefined ? {} : { message }),
      };
    }
  }
  return undefined;
};

const parseSuccess = (stdout: string): ProbeData => {
  let value: unknown;
  try {
    value = JSON.parse(stdout);
  } catch {
    return failed("invalid_json");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return failed("invalid_payload");
  }
  const header = decodeTokenPlanHeader(value);
  if (Option.isNone(header)) return failed("invalid_payload");
  if (header.value.hasQuotaData !== true) return { status: "no_data" };
  const record = value as Record<string, unknown>;
  const windows: ServerProviderUsageWindow[] = [];
  for (const [prefix, kind, label] of periods) {
    const ratio = record[prefix + "Percentage"];
    if (ratio === undefined) continue;
    if (typeof ratio !== "number" || !Number.isFinite(ratio) || ratio < 0 || ratio > 1) {
      return failed("invalid_payload");
    }
    const reset = record[prefix + "ResetTime"];
    windows.push({
      id: `bailian_token_plan_${kind}`,
      kind,
      label,
      usedPercent: ratio === 0 ? 0 : ratio * 100,
      ...(typeof reset === "number" && reset > 0 && reset <= MAX_ISO_TIME_MS
        ? { resetsAt: DateTime.formatIso(DateTime.makeUnsafe(reset)) }
        : {}),
    });
  }
  return windows.length ? { status: "ok", windows } : failed("invalid_payload");
};

const classifyOutcome = (outcome: BailianProcessOutcome): ProbeData => {
  if (outcome.errorCode === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return failed("cli_error");
  if (
    outcome.errorCode === "ETIMEDOUT" ||
    outcome.errorCode === "ABORT_ERR" ||
    outcome.errorName === "AbortError" ||
    outcome.killed
  ) {
    return { status: "timeout", errorCode: "timeout" };
  }
  if (outcome.exitCode === 0 && outcome.errorCode === undefined) {
    return parseSuccess(outcome.stdout);
  }
  const errorInfo = parseCliError(outcome.stdout) ?? parseCliError(outcome.stderr);
  const searchable = `${outcome.stdout}\n${outcome.stderr}\n${errorInfo?.message ?? ""}`;
  if (outcome.exitCode === 5 || errorInfo?.code === 5 || errorInfo?.codeName === "TIMEOUT") {
    return { status: "timeout", errorCode: "timeout" };
  }
  if (outcome.exitCode === 6 || errorInfo?.code === 6 || errorInfo?.codeName === "NETWORK") {
    return failed("network_error");
  }
  if (
    outcome.exitCode === 3 ||
    errorInfo?.code === 3 ||
    errorInfo?.codeName === "AUTH" ||
    AUTH_FAILURE_PATTERN.test(searchable)
  ) {
    return { status: "not_authenticated" };
  }
  if (outcome.exitCode === null && outcome.errorCode !== undefined) return failed("cli_error");
  if (outcome.exitCode !== 0) return failed("cli_error");
  return failed("unknown");
};

const makeProcessOptions = (platform: NodeJS.Platform): BailianExecOptions =>
  platform === "win32"
    ? {
        shell: false,
        windowsHide: true,
        timeout: BAILIAN_TIMEOUT_MS,
        maxBuffer: BAILIAN_MAX_BUFFER_BYTES,
      }
    : {
        shell: false,
        timeout: BAILIAN_TIMEOUT_MS,
        maxBuffer: BAILIAN_MAX_BUFFER_BYTES,
      };

const resolveWindowsShim = Effect.fn("VibeBossBailianUsage.resolveWindowsShim")(function* (
  host: BailianUsageHost,
  shimPath: string,
  directories: ReadonlyArray<string>,
): Effect.fn.Return<LaunchResolution> {
  const path = NodePath.win32;
  const text = yield* hostReadTextFile(host, shimPath);
  if (text === undefined) return { kind: "failed", errorCode: "cli_error" };
  const relativeScript = npmNodeShimScript(text);
  if (relativeScript === undefined) {
    return { kind: "failed", errorCode: "unsupported_shim" };
  }
  const shimDirectory = path.dirname(shimPath);
  const scriptPath = path.resolve(shimDirectory, relativeScript);
  const relative = path.relative(shimDirectory, scriptPath);
  if (
    relative === "" ||
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    return { kind: "failed", errorCode: "unsupported_shim" };
  }
  if (!(yield* hostIsFile(host, scriptPath))) {
    return { kind: "failed", errorCode: "cli_error" };
  }
  let node = path.join(shimDirectory, "node.exe");
  if (!(yield* hostIsFile(host, node))) {
    node = "";
    for (const directory of directories) {
      const candidate = path.join(directory, "node.exe");
      if (yield* hostIsFile(host, candidate)) {
        node = candidate;
        break;
      }
    }
  }
  if (node === "") {
    if (host.env.ELECTRON_RUN_AS_NODE === "1" || !host.electron) {
      node = host.execPath;
    } else {
      return { kind: "failed", errorCode: "node_unavailable" };
    }
  }
  return {
    kind: "ready",
    launch: {
      file: node,
      args: [scriptPath, ...BAILIAN_ARGS],
      options: makeProcessOptions("win32"),
    },
  };
});

const resolveLaunch = Effect.fn("VibeBossBailianUsage.resolveLaunch")(function* (
  host: BailianUsageHost,
): Effect.fn.Return<LaunchResolution> {
  const directories = searchDirectories(host);
  if (host.platform === "win32") {
    const path = NodePath.win32;
    let shimPath: string | undefined;
    for (const directory of directories) {
      const executable = path.join(directory, `${BAILIAN_BIN}.exe`);
      if (yield* hostIsFile(host, executable)) {
        return {
          kind: "ready",
          launch: {
            file: executable,
            args: [...BAILIAN_ARGS],
            options: makeProcessOptions("win32"),
          },
        };
      }
      if (shimPath === undefined) {
        const candidate = path.join(directory, `${BAILIAN_BIN}.cmd`);
        if (yield* hostIsFile(host, candidate)) shimPath = candidate;
      }
    }
    if (shimPath === undefined) return { kind: "not_installed" };
    return yield* resolveWindowsShim(host, shimPath, directories);
  }

  const path = pathForPlatform(host.platform);
  let nonExecutableCandidate: string | undefined;
  for (const directory of directories) {
    const candidate = path.join(directory, BAILIAN_BIN);
    if (yield* hostIsExecutableFile(host, candidate)) {
      return {
        kind: "ready",
        launch: {
          file: candidate,
          args: [...BAILIAN_ARGS],
          options: makeProcessOptions(host.platform),
        },
      };
    }
    if (nonExecutableCandidate === undefined && (yield* hostIsFile(host, candidate))) {
      nonExecutableCandidate = candidate;
    }
  }
  if (nonExecutableCandidate !== undefined) return { kind: "failed", errorCode: "cli_error" };
  return { kind: "not_installed" };
});

const probe = Effect.fn("VibeBossBailianUsage.probe")(function* (host: BailianUsageHost) {
  const resolution = yield* resolveLaunch(host);
  if (resolution.kind === "not_installed") return { status: "not_installed" } as const;
  if (resolution.kind === "failed") return failed(resolution.errorCode);
  const outcome = yield* runBailianProcess(host, resolution.launch);
  return classifyOutcome(outcome);
});

const isoFromMillis = (millis: number): string => DateTime.formatIso(DateTime.makeUnsafe(millis));

const toSnapshot = (checkedAtMillis: number, data: ProbeData): Reading => ({
  ...data,
  checkedAt: isoFromMillis(checkedAtMillis),
  windows: data.windows ?? [],
});

// Older clients understand a single monthly meter. Never substitute a shorter window.
const legacySnapshot = ({ windows, ...snapshot }: Reading): VibeBossBailianUsageSnapshot => {
  const month = windows.find((window) => window.kind === "monthly");
  if (!month) return snapshot.status === "ok" ? { ...snapshot, status: "no_data" } : snapshot;
  return {
    ...snapshot,
    usedPercent: month.usedPercent,
    ...(month.resetsAt === undefined ? {} : { resetsAt: month.resetsAt }),
  };
};

const makeDefaultHost = Effect.fn("VibeBossBailianUsage.defaultHost")(function* () {
  const platform = yield* HostProcess.Platform;
  const env = yield* HostProcess.Environment;
  const execPath = yield* HostProcess.ExecutablePath;
  return {
    platform,
    env,
    execPath,
    electron: process.versions.electron !== undefined,
    isFile: async (filePath: string) => {
      try {
        return (await NodeFS.promises.stat(filePath)).isFile();
      } catch {
        return false;
      }
    },
    isExecutableFile: isExecutableFileWithNode,
    readTextFile: async (filePath: string) => {
      try {
        return await NodeFS.promises.readFile(filePath, "utf8");
      } catch {
        return undefined;
      }
    },
    execFile: (
      file: string,
      args: ReadonlyArray<string>,
      options: BailianExecOptions,
      signal: AbortSignal,
    ): Promise<BailianProcessOutcome> =>
      new Promise((resolve) => {
        try {
          NodeChildProcess.execFile(
            file,
            [...args],
            { ...options, encoding: "utf8", signal },
            (error, stdout, stderr) => {
              if (error === null) {
                resolve({
                  stdout: typeof stdout === "string" ? stdout : "",
                  stderr: typeof stderr === "string" ? stderr : "",
                  exitCode: 0,
                  errorCode: undefined,
                  errorName: undefined,
                  killed: false,
                  signal: null,
                });
                return;
              }
              resolve({
                ...outcomeFromError(error),
                stdout: typeof stdout === "string" ? stdout : "",
                stderr: typeof stderr === "string" ? stderr : "",
              });
            },
          );
        } catch (error) {
          resolve(outcomeFromError(error));
        }
      }),
  } satisfies BailianUsageHost;
});

interface CacheEntry {
  readonly snapshot: Reading;
  readonly expiresAt: number;
}

export class VibeBossBailianUsage extends Context.Service<
  VibeBossBailianUsage,
  {
    readonly getWindows: (input: VibeBossBailianUsageInput) => Effect.Effect<Reading>;
    readonly getSnapshot: (
      input: VibeBossBailianUsageInput,
    ) => Effect.Effect<VibeBossBailianUsageSnapshot>;
  }
>()("t3/vibeboss/BailianUsage/VibeBossBailianUsage") {}

export const make = Effect.gen(function* () {
  const hostOverride = yield* BailianUsageHostRef;
  const host = hostOverride ?? (yield* makeDefaultHost());
  const serviceScope = yield* Effect.scope;
  let cache: CacheEntry | undefined;

  // A zero TTL shares only the running probe, including across fresh requests.
  const refresh = yield* Effect.gen(function* () {
    const data = yield* probe(host);
    const checkedAt = yield* Clock.currentTimeMillis;
    const snapshot = toSnapshot(checkedAt, data);
    const cacheable = snapshot.status === "ok" || snapshot.status === "no_data";
    cache = cacheable ? { snapshot, expiresAt: checkedAt + CACHE_TTL_MS } : undefined;
    return snapshot;
  }).pipe(Effect.cachedWithTTL(0));

  const getWindows = Effect.fn("VibeBossBailianUsage.getWindows")(function* (
    input: VibeBossBailianUsageInput,
  ): Effect.fn.Return<Reading> {
    const now = yield* Clock.currentTimeMillis;
    if (input.fresh !== true && cache !== undefined && cache.expiresAt > now) return cache.snapshot;

    // Only service shutdown can cancel bl, even if every client disconnects.
    const query = yield* Effect.forkIn(refresh, serviceScope, { startImmediately: true });
    return yield* Fiber.join(query);
  });

  return VibeBossBailianUsage.of({
    getWindows,
    getSnapshot: Effect.fn("VibeBossBailianUsage.getSnapshot")((input: VibeBossBailianUsageInput) =>
      getWindows(input).pipe(Effect.map(legacySnapshot)),
    ),
  });
});

export const layer = Layer.effect(VibeBossBailianUsage, make);
