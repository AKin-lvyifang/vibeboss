import { collectUint8StreamText } from "@t3tools/provider-core/server/collectStreamText";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { satisfiesSemverRange } from "@t3tools/shared/semver";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import {
  NPM_DISK_FULL_ERROR,
  NPM_REGISTRIES_ERROR,
  npmCliPackages,
} from "@t3tools/shared/vendorCliInstall";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { installDiagnostics } from "./VibeBossInstallDiagnostics.ts";

// Leave time for the process group to stop and its exit to be observed before reporting failure.
export const installTimeoutMs = Duration.toMillis("15 minutes") - 500;

// npm's fetch-timeout starts after the proxy tunnel and TLS handshake. Observe the
// pinned Node's request lifecycle from creation, without consuming response streams.
// Only the private npm command gets this preload, never its install scripts or dsh.
const monitor =
  "--import=data:text/javascript," +
  encodeURIComponent(`
  import { subscribe } from "node:diagnostics_channel";
  const pending = new Map();
  let lastData = 0;
  subscribe("http.client.request.created", ({ request }) => {
    if (!pending.size) lastData = performance.now();
    pending.set(request, 0);
    request.once("close", () => {
      if (request.res) lastData = performance.now();
      pending.delete(request);
    });
  });
  setInterval(() => {
    if (!pending.size) return;
    const now = performance.now();
    for (const [request, previous] of pending) {
      const received = request.socket?.bytesRead ?? 0;
      if (received > previous) {
        pending.set(request, received);
        lastData = now;
      }
    }
    if (lastData === now) process.stdout.write(".");
    if (now - lastData >= 90000) {
      console.error("npm network timeout");
      process.exit(1);
    }
  }, 2000).unref();
`);

const official = "https://registry.npmjs.org";
const mirror = "https://registry.npmmirror.com";
const metadata = Schema.Struct({
  name: Schema.String,
  version: Schema.String.check(Schema.isPattern(/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/u)),
  engines: Schema.optionalKey(
    Schema.Struct({
      node: Schema.optionalKey(
        Schema.String.check(Schema.isMaxLength(128), Schema.isPattern(/^[v0-9xX.*^~<>=| -]*$/u)),
      ),
    }),
  ),
});

export const make = Effect.fn("VibeBossNpmInstall.make")(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const home = yield* HostProcess.HomeDirectory;
  const http = HttpClient.withScope(yield* HttpClient.HttpClient);

  const lookup = Effect.fn("VibeBossNpmInstall.lookup")(
    function* (registry: string, name: string) {
      const response = yield* http
        .get(`${registry}/${name}/latest`)
        .pipe(Effect.flatMap(HttpClientResponse.filterStatusOk));
      const data = yield* response.json.pipe(Effect.flatMap(Schema.decodeUnknownEffect(metadata)));
      if (data.name !== name) return yield* Effect.fail("wrong-package" as const);
      return { registry, data };
    },
    Effect.scoped,
    Effect.timeout("10 seconds"),
  );

  return Effect.fn("VibeBossNpmInstall.install")(function* (
    driver: keyof typeof npmCliPackages,
    env: NodeJS.ProcessEnv,
    runtime?: {
      readonly node: string;
      readonly npm: string;
      readonly prefix: string;
      readonly lookupOnly?: boolean;
    },
  ) {
    const name = npmCliPackages[driver];
    const scopeKey = name.split("/")[0] + ":registry";
    let log = "";
    const run = Effect.fn("VibeBossNpmInstall.run")(
      function* (command: string, args: string[]) {
        const monitored = runtime && args[0] === "install";
        const resolved = runtime
          ? {
              command: runtime.node,
              args:
                command === "npm" ? [...(monitored ? [monitor] : []), runtime.npm, ...args] : args,
              shell: false,
            }
          : yield* resolveSpawnCommand(command, args, { env });
        const child = yield* spawner.spawn(
          ChildProcess.make(resolved.command, resolved.args, {
            env,
            cwd: home,
            extendEnv: false,
            shell: resolved.shell,
            stdin: "ignore",
            forceKillAfter: "250 millis",
          }),
        );
        const [code, output] = yield* Effect.all(
          [
            child.exitCode,
            collectUint8StreamText({
              stream: monitored
                ? child.stdout.pipe(
                    Stream.timeoutOrElse({
                      duration: "45 minutes",
                      orElse: () => Stream.fail("timeout" as const),
                    }),
                  )
                : child.stdout,
              maxBytes: 8192,
            }),
            child.stderr.pipe(
              Stream.decodeText(),
              Stream.runForEach((chunk) =>
                Effect.sync(() => {
                  if (args[0] === "install") log = (log + chunk).slice(-8192);
                }),
              ),
            ),
          ],
          { concurrency: "unbounded" },
        );
        if (Number(code) !== 0) return yield* Effect.fail("exit" as const);
        return output.text.trim();
      },
      Effect.scoped,
      (effect, _command, args) =>
        args[0] !== "install" ? effect.pipe(Effect.timeout("15 seconds")) : effect,
    );

    const node = yield* run("node", ["--version"]).pipe(Effect.orElseSucceed(() => ""));
    if (!/^v?\d+\.\d+\.\d+/u.test(node)) {
      return {
        phase: "failed",
        failureReason: "missing_node_or_npm",
        message: "Install Node.js and npm, then try again.",
      } as const;
    }
    // Ask npm for the effective global settings, including package scopes and environment overrides.
    const config = yield* run("npm", ["config", "get", "registry", scopeKey, "--global"]).pipe(
      Effect.orElseSucceed(() => ""),
    );
    const settings = config.split(/\r?\n/u);
    const usePublic =
      settings.some(
        (line) => line === "registry=" + official + "/" || line === "registry=" + official,
      ) && settings.includes(scopeKey + "=undefined");
    const install = Effect.fn("VibeBossNpmInstall.attempt")(function* (
      data: typeof metadata.Type,
      registry?: string,
    ) {
      if (runtime?.lookupOnly) return data.version;
      const range = data.engines?.node?.trim();
      if (range && range !== "*" && !satisfiesSemverRange(node, range)) {
        return {
          phase: "failed",
          requiredNodeVersion: range,
          message: `Install Node.js ${range}, then try again.`,
        } as const;
      }
      log = "";
      const result = yield* run("npm", [
        "install",
        "-g",
        name + "@" + data.version,
        ...(runtime ? ["--prefix", runtime.prefix] : []),
        ...(registry ? ["--registry=" + registry] : []),
        ...(runtime
          ? ["--fetch-retries=0", "--fetch-timeout=2700000"]
          : ["--fetch-retries=1", "--fetch-timeout=60000"]),
        "--no-audit",
        "--no-fund",
      ]).pipe(Effect.result);
      if (result._tag === "Success") return null;
      const diagnostics = installDiagnostics(
        log,
        env,
        PlatformError.isPlatformError(result.failure) &&
          result.failure.reason._tag === "PermissionDenied"
          ? "permission_denied"
          : undefined,
      );
      const message =
        diagnostics.failureReason === "permission_denied"
          ? "The installer was not allowed to write its files. Check the folder permissions, then try again."
          : diagnostics.failureReason === "missing_node_or_npm"
            ? "Install Node.js and npm, then try again."
            : /\bENOSPC\b|no space left on device/iu.test(log)
              ? NPM_DISK_FULL_ERROR
              : null;
      if (runtime && message === NPM_DISK_FULL_ERROR)
        return {
          phase: "failed" as const,
          message,
          ...diagnostics,
          failureReason: "disk_full" as const,
        };
      if (runtime && /\bEINTEGRITY\b/iu.test(log))
        return {
          phase: "failed" as const,
          message: "Package integrity check failed.",
          ...diagnostics,
          failureReason: "checksum" as const,
        };
      if (message) return { phase: "failed" as const, message, ...diagnostics };
      return yield* Effect.fail(result.failure);
    });

    if (!usePublic) {
      // npm keeps control of private registry URLs, authentication and certificates.
      const custom = yield* run("npm", [
        "view",
        name + "@latest",
        "name",
        "version",
        "engines",
        "--json",
        "--global",
        "--fetch-retries=0",
        "--fetch-timeout=10000",
      ]).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(metadata))),
        Effect.orElseSucceed(() => null),
      );
      if (custom?.name !== name) {
        return {
          phase: "failed",
          failureReason: "network_timeout",
          message: "Could not read the configured npm registry.",
        } as const;
      }
      return yield* install(custom).pipe(
        Effect.orElseSucceed(() => ({
          phase: "failed" as const,
          message: "The npm installer failed.",
          ...installDiagnostics(log, env),
        })),
      );
    }
    const fromPublicRegistry = Effect.gen(function* () {
      const first = yield* Effect.race(lookup(official, name), lookup(mirror, name));
      return yield* install(first.data, first.registry).pipe(
        Effect.catch(() => {
          const other = first.registry === official ? mirror : official;
          return lookup(other, name).pipe(Effect.flatMap(({ data }) => install(data, other)));
        }),
      );
    });
    return yield* fromPublicRegistry.pipe(
      Effect.orElseSucceed(() => ({
        phase: "failed" as const,
        message: NPM_REGISTRIES_ERROR,
        ...installDiagnostics(log, env),
      })),
    );
  });
});
