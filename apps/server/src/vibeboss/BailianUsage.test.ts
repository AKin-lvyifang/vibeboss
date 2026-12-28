import { expect, it } from "@effect/vitest";
import type {
  VibeBossBailianUsageInput,
  VibeBossBailianUsageSnapshot,
} from "@t3tools/contracts/vibebossBailianUsage";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { describe } from "vite-plus/test";

import * as ArkUsage from "./ArkUsage.ts";
import * as BailianUsage from "./BailianUsage.ts";

interface FakeFile {
  readonly executable?: boolean;
  readonly text?: string;
}

interface ExecCall {
  readonly file: string;
  readonly args: ReadonlyArray<string>;
  readonly options: BailianUsage.BailianExecOptions;
}

const makeHost = (options: {
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly execPath?: string;
  readonly electron?: boolean;
  readonly files?: Record<string, FakeFile | string>;
  readonly execFile?: (
    file: string,
    args: ReadonlyArray<string>,
    callOptions: BailianUsage.BailianExecOptions,
  ) => Promise<BailianUsage.BailianProcessOutcome> | BailianUsage.BailianProcessOutcome;
}) => {
  const platform = options.platform ?? "darwin";
  const fileKey = (filePath: string) => (platform === "win32" ? filePath.toLowerCase() : filePath);
  const files = new Map<string, FakeFile>();
  for (const [filePath, entry] of Object.entries(options.files ?? {})) {
    files.set(
      fileKey(filePath),
      typeof entry === "string" ? { executable: true, text: entry } : entry,
    );
  }
  const calls: ExecCall[] = [];
  const host: BailianUsage.BailianUsageHost = {
    platform,
    env: options.env ?? {},
    execPath: options.execPath ?? "/usr/local/bin/node",
    electron: options.electron ?? false,
    isFile: async (filePath) => files.has(fileKey(filePath)),
    isExecutableFile: async (filePath) => {
      const entry = files.get(fileKey(filePath));
      return entry !== undefined && entry.executable !== false;
    },
    readTextFile: async (filePath) => files.get(fileKey(filePath))?.text,
    execFile: async (file, args, callOptions) => {
      calls.push({ file, args: [...args], options: callOptions });
      if (options.execFile === undefined) throw new Error("unexpected bl launch");
      return await options.execFile(file, args, callOptions);
    },
  };
  return { host, calls };
};

const success = (payload: unknown): BailianUsage.BailianProcessOutcome => ({
  stdout: typeof payload === "string" ? payload : JSON.stringify(payload),
  stderr: "",
  exitCode: 0,
  errorCode: undefined,
  errorName: undefined,
  killed: false,
  signal: null,
});

const exited = (
  exitCode: number,
  stdout = "",
  stderr = "",
): BailianUsage.BailianProcessOutcome => ({
  stdout,
  stderr,
  exitCode,
  errorCode: undefined,
  errorName: undefined,
  killed: false,
  signal: null,
});

const processError = (
  errorCode: string,
  extra: Partial<BailianUsage.BailianProcessOutcome> = {},
): BailianUsage.BailianProcessOutcome => ({
  stdout: "",
  stderr: "",
  exitCode: null,
  errorCode,
  errorName: "Error",
  killed: false,
  signal: null,
  ...extra,
});

const posixHost = (
  outcome:
    | BailianUsage.BailianProcessOutcome
    | (() => BailianUsage.BailianProcessOutcome | Promise<BailianUsage.BailianProcessOutcome>),
  options: {
    readonly env?: NodeJS.ProcessEnv;
    readonly files?: Record<string, FakeFile | string>;
  } = {},
) =>
  makeHost({
    platform: "darwin",
    env: options.env ?? { PATH: "/usr/local/bin:/usr/bin" },
    files: options.files ?? { "/usr/local/bin/bl": { executable: true } },
    execFile: typeof outcome === "function" ? () => outcome() : () => outcome,
  });

const serviceFrom = (host: BailianUsage.BailianUsageHost) =>
  BailianUsage.make.pipe(Effect.provideService(BailianUsage.BailianUsageHostRef, host));

const readSnapshot = (host: BailianUsage.BailianUsageHost, input: VibeBossBailianUsageInput = {}) =>
  Effect.gen(function* () {
    const service = yield* serviceFrom(host);
    return yield* service.getSnapshot(input);
  });

const NOW = Date.parse("2026-12-27T08:00:00.000Z");
const NOW_ISO = "2026-12-27T08:00:00.000Z";
const RESET_ISO = "2027-01-15T09:30:00.000Z";
const RESET_MILLIS = Date.parse(RESET_ISO);

describe("VibeBossBailianUsage", () => {
  it.effect("reads real zero and fractional usage with full precision", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const cases = [
        { percentage: 0, usedPercent: 0 },
        { percentage: 0.008643, usedPercent: 0.008643 * 100 },
        { percentage: 0.00004, usedPercent: 0.00004 * 100 },
        { percentage: 1, usedPercent: 100 },
      ];
      for (const entry of cases) {
        const { host, calls } = posixHost(
          success({
            hasQuotaData: true,
            per1MonthPercentage: entry.percentage,
            per1MonthResetTime: RESET_MILLIS,
          }),
        );
        const snapshot = yield* readSnapshot(host);
        expect(snapshot).toEqual({
          status: "ok",
          checkedAt: NOW_ISO,
          usedPercent: entry.usedPercent,
          resetsAt: RESET_ISO,
        });
        expect(calls).toHaveLength(1);
        expect(calls[0]).toEqual({
          file: "/usr/local/bin/bl",
          args: ["usage", "token-plan", "--output", "json"],
          options: { shell: false, timeout: 10_000, maxBuffer: 256 * 1024 },
        });
      }
    }),
  );

  it.effect("finds bl in /opt/homebrew/bin when PATH does not include it", () =>
    Effect.gen(function* () {
      const { host, calls } = posixHost(
        success({
          hasQuotaData: true,
          per1MonthPercentage: 0.5,
          per1MonthResetTime: RESET_MILLIS,
        }),
        {
          env: { PATH: "/usr/bin:/bin" },
          files: { "/opt/homebrew/bin/bl": { executable: true } },
        },
      );
      const snapshot = yield* readSnapshot(host);
      expect(snapshot).toMatchObject({ status: "ok", usedPercent: 50, resetsAt: RESET_ISO });
      expect(calls[0]?.file).toBe("/opt/homebrew/bin/bl");
    }),
  );

  it.effect("treats missing quota data as no_data and ignores invalid reset time", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const noData = yield* readSnapshot(posixHost(success({ hasQuotaData: false })).host);
      expect(noData).toEqual({ status: "no_data", checkedAt: NOW_ISO });
      expect(noData.usedPercent).toBeUndefined();
      expect(noData.resetsAt).toBeUndefined();
      expect(noData.errorCode).toBeUndefined();

      const badReset = yield* readSnapshot(
        posixHost(
          success({
            hasQuotaData: true,
            per1MonthPercentage: 0.25,
            per1MonthResetTime: -1,
          }),
        ).host,
      );
      expect(badReset).toEqual({ status: "ok", checkedAt: NOW_ISO, usedPercent: 25 });
    }),
  );

  it.effect("reports not_installed only when no bl candidate exists", () =>
    Effect.gen(function* () {
      let launched = false;
      const { host } = makeHost({
        platform: "darwin",
        env: { PATH: "/usr/bin:/bin" },
        files: {},
        execFile: () => {
          launched = true;
          return success({ hasQuotaData: true, per1MonthPercentage: 0 });
        },
      });
      const snapshot = yield* readSnapshot(host);
      expect(snapshot.status).toBe("not_installed");
      expect(snapshot.errorCode).toBeUndefined();
      expect(snapshot.usedPercent).toBeUndefined();
      expect(launched).toBe(false);
    }),
  );

  it.effect("treats launch-stage ENOENT, EACCES and non-executable files as failed cli_error", () =>
    Effect.gen(function* () {
      for (const errorCode of ["ENOENT", "EACCES"]) {
        const { host } = posixHost(processError(errorCode));
        const snapshot = yield* readSnapshot(host);
        expect(snapshot.status).toBe("failed");
        expect(snapshot.errorCode).toBe("cli_error");
      }
      let launched = false;
      const { host } = posixHost(success({ hasQuotaData: true, per1MonthPercentage: 0 }), {
        files: { "/usr/local/bin/bl": { executable: false } },
      });
      const executableHost: BailianUsage.BailianUsageHost = {
        ...host,
        execFile: async () => {
          launched = true;
          throw new Error("must not launch a non-executable file");
        },
      };
      const snapshot = yield* readSnapshot(executableHost);
      expect(snapshot.status).toBe("failed");
      expect(snapshot.errorCode).toBe("cli_error");
      expect(launched).toBe(false);
    }),
  );

  it.effect("classifies authentication failures as not_authenticated", () =>
    Effect.gen(function* () {
      const outcomes: ReadonlyArray<BailianUsage.BailianProcessOutcome> = [
        exited(3),
        exited(1, JSON.stringify({ error: { code: 3, message: "authorization required" } })),
        exited(1, "", "Error: no console access token"),
        exited(1, "", "not logged in"),
        exited(1, JSON.stringify({ error: { code: 4, message: "token expired" } })),
        exited(1, "", "unauthorized"),
        exited(1, "", "login required"),
      ];
      for (const outcome of outcomes) {
        const snapshot = yield* readSnapshot(posixHost(outcome).host);
        expect(snapshot.status).toBe("not_authenticated");
        expect(snapshot.errorCode).toBeUndefined();
        expect(snapshot.usedPercent).toBeUndefined();
      }
    }),
  );

  it.effect("classifies failed queries without leaking secrets or pretending zero", () =>
    Effect.gen(function* () {
      const cliFailures = [
        exited(
          1,
          JSON.stringify({ error: { code: 1, message: "OAuth session file access failed" } }),
        ),
        exited(1, "", "Bearer secret_tok sk-xxxx failed"),
        processError("ERR_CHILD_PROCESS_STDIO_MAXBUFFER", { killed: true }),
      ];
      for (const outcome of cliFailures) {
        const snapshot = yield* readSnapshot(posixHost(outcome).host);
        expect(snapshot.status).toBe("failed");
        expect(snapshot.errorCode).toBe("cli_error");
        expect(snapshot.usedPercent).toBeUndefined();
        expect(JSON.stringify(snapshot)).not.toContain("secret_tok");
        expect(JSON.stringify(snapshot)).not.toContain("sk-xxxx");
      }

      for (const outcome of [
        exited(6),
        exited(1, JSON.stringify({ error: { code: 6, message: "network down" } })),
      ]) {
        const snapshot = yield* readSnapshot(posixHost(outcome).host);
        expect(snapshot.status).toBe("failed");
        expect(snapshot.errorCode).toBe("network_error");
      }

      const invalidJson = yield* readSnapshot(posixHost(exited(0, "not json")).host);
      expect(invalidJson).toMatchObject({ status: "failed", errorCode: "invalid_json" });

      for (const payload of [
        null,
        [],
        { hasQuotaData: true, per1MonthPercentage: 1.2 },
        { hasQuotaData: true, per1MonthPercentage: -0.1 },
        { hasQuotaData: true, per1MonthPercentage: "0.5" },
        { hasQuotaData: true },
        { hasQuotaData: "true" },
      ]) {
        const snapshot = yield* readSnapshot(posixHost(success(payload)).host);
        expect(snapshot.status).toBe("failed");
        expect(snapshot.errorCode).toBe("invalid_payload");
        expect(snapshot.usedPercent).toBeUndefined();
      }
    }),
  );

  it.effect("classifies timeouts including exit code 5 and abort errors", () =>
    Effect.gen(function* () {
      const outcomes: ReadonlyArray<BailianUsage.BailianProcessOutcome> = [
        processError("ETIMEDOUT", { killed: true }),
        processError("ABORT_ERR", { errorName: "AbortError" }),
        exited(5),
        exited(1, JSON.stringify({ error: { code: 5, message: "timed out" } })),
        processError("UNKNOWN", { killed: true }),
      ];
      for (const outcome of outcomes) {
        const snapshot = yield* readSnapshot(posixHost(outcome).host);
        expect(snapshot.status).toBe("timeout");
        expect(snapshot.errorCode).toBe("timeout");
        expect(snapshot.usedPercent).toBeUndefined();
      }
    }),
  );

  it.effect("runs bl.exe directly on Windows without a shell", () =>
    Effect.gen(function* () {
      const { host, calls } = makeHost({
        platform: "win32",
        env: { PATH: "C:\\tools" },
        files: { "C:\\tools\\bl.exe": {} },
        execFile: () =>
          success({
            hasQuotaData: true,
            per1MonthPercentage: 0.5,
            per1MonthResetTime: RESET_MILLIS,
          }),
      });
      const snapshot = yield* readSnapshot(host);
      expect(snapshot).toMatchObject({ status: "ok", usedPercent: 50, resetsAt: RESET_ISO });
      expect(calls).toEqual([
        {
          file: "C:\\tools\\bl.exe",
          args: ["usage", "token-plan", "--output", "json"],
          options: {
            shell: false,
            windowsHide: true,
            timeout: 10_000,
            maxBuffer: 256 * 1024,
          },
        },
      ]);
    }),
  );

  it.effect("runs a standard npm .cmd shim with Node without cmd.exe", () =>
    Effect.gen(function* () {
      const shim = (run: string) =>
        [
          "@ECHO off",
          "GOTO start",
          ":find_dp0",
          "SET dp0=%~dp0",
          "EXIT /b",
          ":start",
          "SETLOCAL",
          "CALL :find_dp0",
          "",
          'IF EXIST "%dp0%\\node.exe" (',
          '  SET "_prog=%dp0%\\node.exe"',
          ") ELSE (",
          '  SET "_prog=node"',
          "  SET PATHEXT=%PATHEXT:;.JS;=;%",
          ")",
          "",
          run,
          "",
        ].join("\r\n");
      const shimText = shim(
        'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\bailian-cli\\dist\\bailian.mjs" %*',
      );
      const npmDir = "C:\\Users\\me\\AppData\\Roaming\\npm";
      const scriptPath = `${npmDir}\\node_modules\\bailian-cli\\dist\\bailian.mjs`;
      const payload = success({ hasQuotaData: true, per1MonthPercentage: 0.8643 });

      const bundledNode = makeHost({
        platform: "win32",
        env: { PATH: `${npmDir};C:\\Program Files\\nodejs` },
        files: {
          [`${npmDir}\\bl.cmd`]: shimText,
          [`${npmDir}\\node.exe`]: {},
          [scriptPath]: "",
        },
        execFile: () => payload,
      });
      const bundledSnapshot = yield* readSnapshot(bundledNode.host);
      expect(bundledSnapshot).toMatchObject({ status: "ok", usedPercent: 0.8643 * 100 });
      expect(bundledNode.calls).toEqual([
        {
          file: `${npmDir}\\node.exe`,
          args: [scriptPath, "usage", "token-plan", "--output", "json"],
          options: {
            shell: false,
            windowsHide: true,
            timeout: 10_000,
            maxBuffer: 256 * 1024,
          },
        },
      ]);

      const pathNode = makeHost({
        platform: "win32",
        env: { PATH: `${npmDir};C:\\Program Files\\nodejs` },
        files: {
          [`${npmDir}\\bl.cmd`]: shimText,
          [`${npmDir}\\node_modules\\bailian-cli\\dist\\bailian.mjs`]: "",
          "C:\\Program Files\\nodejs\\node.exe": {},
        },
        execFile: () => payload,
      });
      const pathSnapshot = yield* readSnapshot(pathNode.host);
      expect(pathSnapshot.status).toBe("ok");
      expect(pathNode.calls[0]?.file).toBe("C:\\Program Files\\nodejs\\node.exe");
      expect(pathNode.calls[0]?.args).toEqual([
        scriptPath,
        "usage",
        "token-plan",
        "--output",
        "json",
      ]);
      expect(pathNode.calls[0]?.options.shell).toBe(false);
    }),
  );

  it.effect("rejects nonstandard or escaping shims without running cmd.exe", () =>
    Effect.gen(function* () {
      for (const shimText of [
        "@ECHO off\r\nnode evil.js %*\r\n",
        [
          "@ECHO off",
          "GOTO start",
          ":find_dp0",
          "SET dp0=%~dp0",
          "EXIT /b",
          ":start",
          "SETLOCAL",
          "CALL :find_dp0",
          'IF EXIST "%dp0%\\node.exe" (',
          '  SET "_prog=%dp0%\\node.exe"',
          ") ELSE (",
          '  SET "_prog=node"',
          "  SET PATHEXT=%PATHEXT:;.JS;=;%",
          ")",
          'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\..\\evil.js" %*',
          "",
        ].join("\r\n"),
      ]) {
        let launched = false;
        const { host } = makeHost({
          platform: "win32",
          env: { PATH: "C:\\npm" },
          files: { "C:\\npm\\bl.cmd": shimText },
          execFile: () => {
            launched = true;
            return success({ hasQuotaData: true, per1MonthPercentage: 0 });
          },
        });
        const snapshot = yield* readSnapshot(host);
        expect(snapshot.status).toBe("failed");
        expect(snapshot.errorCode).toBe("unsupported_shim");
        expect(launched).toBe(false);
      }

      const shimText = [
        "@ECHO off",
        "GOTO start",
        ":find_dp0",
        "SET dp0=%~dp0",
        "EXIT /b",
        ":start",
        "SETLOCAL",
        "CALL :find_dp0",
        'IF EXIST "%dp0%\\node.exe" (',
        '  SET "_prog=%dp0%\\node.exe"',
        ") ELSE (",
        '  SET "_prog=node"',
        "  SET PATHEXT=%PATHEXT:;.JS;=;%",
        ")",
        'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\bailian-cli\\dist\\bailian.mjs" %*',
        "",
      ].join("\r\n");
      const missingScript = makeHost({
        platform: "win32",
        env: { PATH: "C:\\npm" },
        files: { "C:\\npm\\bl.cmd": shimText, "C:\\npm\\node.exe": {} },
        execFile: () => success({ hasQuotaData: true, per1MonthPercentage: 0 }),
      });
      const missingSnapshot = yield* readSnapshot(missingScript.host);
      expect(missingSnapshot.status).toBe("failed");
      expect(missingSnapshot.errorCode).toBe("cli_error");
      expect(missingScript.calls).toHaveLength(0);
    }),
  );

  it.effect("reports node_unavailable for Electron without Node and allows explicit fallback", () =>
    Effect.gen(function* () {
      const npmDir = "C:\\npm";
      const shimText = [
        "@ECHO off",
        "GOTO start",
        ":find_dp0",
        "SET dp0=%~dp0",
        "EXIT /b",
        ":start",
        "SETLOCAL",
        "CALL :find_dp0",
        'IF EXIST "%dp0%\\node.exe" (',
        '  SET "_prog=%dp0%\\node.exe"',
        ") ELSE (",
        '  SET "_prog=node"',
        "  SET PATHEXT=%PATHEXT:;.JS;=;%",
        ")",
        'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\bailian-cli\\dist\\bailian.mjs" %*',
        "",
      ].join("\r\n");
      const scriptPath = `${npmDir}\\node_modules\\bailian-cli\\dist\\bailian.mjs`;
      const baseFiles = {
        [`${npmDir}\\bl.cmd`]: shimText,
        [scriptPath]: "",
      };

      const electronOnly = makeHost({
        platform: "win32",
        env: { PATH: npmDir },
        electron: true,
        execPath: "C:\\VibeBoss\\VibeBoss.exe",
        files: baseFiles,
        execFile: () => success({ hasQuotaData: true, per1MonthPercentage: 0 }),
      });
      const electronSnapshot = yield* readSnapshot(electronOnly.host);
      expect(electronSnapshot.status).toBe("failed");
      expect(electronSnapshot.errorCode).toBe("node_unavailable");
      expect(electronOnly.calls).toHaveLength(0);

      const electronAsNode = makeHost({
        platform: "win32",
        env: { PATH: npmDir, ELECTRON_RUN_AS_NODE: "1" },
        electron: true,
        execPath: "C:\\VibeBoss\\VibeBoss.exe",
        files: baseFiles,
        execFile: () => success({ hasQuotaData: true, per1MonthPercentage: 0.5 }),
      });
      const electronAsNodeSnapshot = yield* readSnapshot(electronAsNode.host);
      expect(electronAsNodeSnapshot.status).toBe("ok");
      expect(electronAsNode.calls[0]?.file).toBe("C:\\VibeBoss\\VibeBoss.exe");

      const plainNode = makeHost({
        platform: "win32",
        env: { PATH: npmDir },
        electron: false,
        execPath: "C:\\nodejs\\node.exe",
        files: baseFiles,
        execFile: () => success({ hasQuotaData: true, per1MonthPercentage: 0.5 }),
      });
      const plainSnapshot = yield* readSnapshot(plainNode.host);
      expect(plainSnapshot.status).toBe("ok");
      expect(plainNode.calls[0]?.file).toBe("C:\\nodejs\\node.exe");
    }),
  );

  it.effect("shares the same bl reading across plan and monthly-only clients", () =>
    Effect.gen(function* () {
      const { host, calls } = posixHost(
        success({
          hasQuotaData: true,
          per5HourPercentage: 0.23,
          per1WeekPercentage: 0.4,
          per1MonthPercentage: 0.86,
          per1MonthResetTime: RESET_MILLIS,
        }),
      );
      const service = yield* serviceFrom(host);
      const plan = yield* service.getWindows({});
      expect(plan.windows.map(({ kind, usedPercent }) => [kind, usedPercent])).toEqual([
        ["session", 23],
        ["weekly", 40],
        ["monthly", 86],
      ]);
      expect(yield* service.getSnapshot({})).toEqual({
        status: "ok",
        checkedAt: plan.checkedAt,
        usedPercent: 86,
        resetsAt: RESET_ISO,
      });
      expect(calls).toHaveLength(1);
    }),
  );

  it.effect("caches ok and no_data for five minutes, skips on fresh, and never caches errors", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      let calls = 0;
      let outcome = success({
        hasQuotaData: true,
        per1MonthPercentage: 0.5,
        per1MonthResetTime: RESET_MILLIS,
      });
      const { host } = posixHost(() => {
        calls += 1;
        return outcome;
      });
      const service = yield* serviceFrom(host);

      const first = yield* service.getSnapshot({});
      expect(first.status).toBe("ok");
      expect(calls).toBe(1);
      expect(yield* service.getSnapshot({})).toEqual(first);
      expect(calls).toBe(1);

      yield* TestClock.adjust("299 seconds");
      expect(yield* service.getSnapshot({})).toEqual(first);
      expect(calls).toBe(1);

      yield* TestClock.adjust("1 second");
      outcome = success({
        hasQuotaData: true,
        per1MonthPercentage: 0.25,
        per1MonthResetTime: RESET_MILLIS,
      });
      const refreshed = yield* service.getSnapshot({});
      expect(refreshed.usedPercent).toBe(25);
      expect(calls).toBe(2);

      outcome = success({
        hasQuotaData: true,
        per1MonthPercentage: 0.1,
        per1MonthResetTime: RESET_MILLIS,
      });
      const fresh = yield* service.getSnapshot({ fresh: true });
      expect(fresh.usedPercent).toBe(10);
      expect(calls).toBe(3);

      outcome = exited(1);
      const failedFirst = yield* service.getSnapshot({ fresh: true });
      expect(failedFirst.status).toBe("failed");
      expect(calls).toBe(4);
      const failedAgain = yield* service.getSnapshot({});
      expect(failedAgain.status).toBe("failed");
      expect(calls).toBe(5);

      outcome = success({ hasQuotaData: false });
      const noData = yield* service.getSnapshot({});
      expect(noData.status).toBe("no_data");
      expect(calls).toBe(6);
      expect(yield* service.getSnapshot({})).toEqual(noData);
      expect(calls).toBe(6);
    }),
  );

  it.effect("coalesces concurrent requests into a single subprocess", () =>
    Effect.gen(function* () {
      const runCase = (fresh: boolean) =>
        Effect.gen(function* () {
          let calls = 0;
          let markStarted = () => {};
          const started = new Promise<void>((resolve) => {
            markStarted = resolve;
          });
          let release = () => {};
          const result = success({
            hasQuotaData: true,
            per1MonthPercentage: 0.5,
            per1MonthResetTime: RESET_MILLIS,
          });
          const gate = new Promise<BailianUsage.BailianProcessOutcome>((resolve) => {
            release = () => resolve(result);
          });
          const { host } = posixHost(() => {
            calls += 1;
            markStarted();
            return gate;
          });
          const service = yield* serviceFrom(host);
          const first = yield* Effect.forkChild(service.getSnapshot({ fresh }), {
            startImmediately: true,
          });
          yield* Effect.promise(() => started);
          const second = yield* Effect.forkChild(service.getSnapshot({ fresh }), {
            startImmediately: true,
          });
          release();
          const [a, b] = [yield* Fiber.join(first), yield* Fiber.join(second)];
          expect(a).toEqual(b);
          expect(calls).toBe(1);
          return a;
        });
      expect((yield* runCase(false)).status).toBe("ok");
      expect((yield* runCase(true)).status).toBe("ok");
    }),
  );

  it.effect("keeps the shared bl query running when the first client disconnects", () =>
    Effect.gen(function* () {
      const started = Promise.withResolvers<void>();
      const result = Promise.withResolvers<BailianUsage.BailianProcessOutcome>();
      const { host, calls } = posixHost(() => {
        started.resolve();
        return result.promise;
      });
      const service = yield* serviceFrom(host);
      const first = yield* Effect.forkChild(service.getSnapshot({}));
      yield* Effect.promise(() => started.promise);
      const second = yield* Effect.forkChild(service.getSnapshot({ fresh: true }), {
        startImmediately: true,
      });

      yield* Fiber.interrupt(first);
      result.resolve(success({ hasQuotaData: true, per1MonthPercentage: 0.5 }));

      expect(yield* Fiber.await(second)).toMatchObject({
        _tag: "Success",
        value: { status: "ok", usedPercent: 50 },
      });
      expect(calls).toHaveLength(1);
    }),
  );

  it.effect("provides the service through its layer", () =>
    Effect.gen(function* () {
      const { host } = posixHost(
        success({ hasQuotaData: true, per1MonthPercentage: 0.5, per1MonthResetTime: RESET_MILLIS }),
      );
      const snapshot: VibeBossBailianUsageSnapshot = yield* Effect.gen(function* () {
        const service = yield* BailianUsage.VibeBossBailianUsage;
        return yield* service.getSnapshot({});
      }).pipe(
        Effect.provide(BailianUsage.layer),
        Effect.provideService(BailianUsage.BailianUsageHostRef, host),
      );
      expect(snapshot.status).toBe("ok");
      expect(snapshot.usedPercent).toBe(50);
    }),
  );
});

it.effect(
  "discovers arkcli without executing it and shares only the selected Coding Plan reading",
  () =>
    Effect.gen(function* () {
      const periods = [
        { label: "session", percent: 0, reset_at: "2027-01-01T09:00:00+08:00" },
        { label: "weekly", percent: 71.5 },
        { label: "monthly", percent: 100 },
      ];
      const { host, calls } = makeHost({
        files: { "/opt/homebrew/bin/arkcli": "" },
        execFile: () =>
          success({
            viewer: { user_id: "private-user" },
            items: [
              { product: "agent-plan", subscribed: true, periods: [] },
              { product: "coding-plan", subscribed: true, periods },
            ],
          }),
      });
      const provide = Effect.provideService(BailianUsage.BailianUsageHostRef, host);
      expect(
        yield* ArkUsage.installed.pipe(
          Effect.provideService(BailianUsage.BailianUsageHostRef, makeHost({}).host),
        ),
      ).toBe(false);
      expect(yield* ArkUsage.installed.pipe(provide)).toBe(true);
      const read = yield* ArkUsage.make.pipe(provide);
      expect(calls).toHaveLength(0);
      const [first, second] = yield* Effect.all([read(), read()], {
        concurrency: "unbounded",
      }).pipe(provide);
      expect(first).toEqual(second);
      expect(
        first.windows.map(({ kind, usedPercent, resetsAt }) => [kind, usedPercent, resetsAt]),
      ).toEqual([
        ["session", 0, "2027-01-01T01:00:00.000Z"],
        ["weekly", 71.5, undefined],
        ["monthly", 100, undefined],
      ]);
      expect(JSON.stringify(first)).not.toContain("private-user");
      yield* read().pipe(provide);
      expect(calls).toMatchObject([
        {
          file: "/opt/homebrew/bin/arkcli",
          args: ["usage", "plan", "--product", "coding-plan", "--format", "json"],
          options: { shell: false, timeout: 10000 },
        },
      ]);
      yield* read(true).pipe(provide);
      expect(calls).toHaveLength(2);
    }),
);
it.effect(
  "returns safe Ark statuses for missing login, expiry, missing plan, invalid results and timeout",
  () =>
    Effect.gen(function* () {
      const item = (props: object) => success({ items: [{ product: "coding-plan", ...props }] });
      for (const [result, status] of [
        [
          exited(1, "", '{"ok":false,"error":{"message":"not configured, run arkcli auth login"}}'),
          "not_authenticated",
        ],
        [exited(1, "", "unknown command usage"), "update_cli"],
        [exited(1, "", 'Error: unknown command "usage" for "arkcli"'), "update_cli"],
        [exited(1, "", "unknown command unrelated"), "failed"],
        [exited(1, "", "usage query failed"), "failed"],
        [item({ error: "token expired private-account", subscribed: false }), "expired"],
        [item({ subscribed: false }), "no_data"],
        [item({ subscribed: true, periods: [{ label: "session", percent: 101 }] }), "invalid_data"],
        [success("not json"), "invalid_data"],
        [processError("ETIMEDOUT"), "timeout"],
      ] as const) {
        const { host } = makeHost({
          files: { "/usr/local/bin/arkcli": "" },
          execFile: () => result,
        });
        const snapshot = yield* Effect.flatMap(ArkUsage.make, (read) => read()).pipe(
          Effect.provideService(BailianUsage.BailianUsageHostRef, host),
        );
        expect(snapshot).toEqual({ status, checkedAt: expect.any(String), windows: [] });
      }
    }),
);
