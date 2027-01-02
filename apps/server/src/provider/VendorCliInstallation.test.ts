import { pruneDeepSeekReleases } from "./VibeBossDeepSeekRuntime.ts";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as TestClock from "effect/testing/TestClock";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ProviderInstallState } from "@t3tools/contracts/providerSetup";
import { withVendorCliInstallPath } from "@t3tools/provider-core/server/instanceEnvironment";
import * as HostProcess from "@t3tools/shared/HostProcess";
import type { VendorCliInstallDriver } from "@t3tools/shared/vendorCliInstall";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Digest from "effect/crypto/Digest";
import * as Base64 from "effect/encoding/Base64";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as VendorCliInstallation from "./VendorCliInstallation.ts";
import * as VibeBossNpmInstall from "./VibeBossNpmInstall.ts";

const testLayer = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 503 }))),
    ),
  ),
);

const isTerminal = (state: ProviderInstallState) =>
  state.phase === "succeeded" || state.phase === "failed" || state.phase === "cancelled";

const claudeCli = `#!/bin/sh\nprintf '%s\\n' '2.1.400 (Claude Code)'\n`;

/** A temp HOME and a fake vendor script; the service runs `sh <script>` in place of the vendor's. */
const makeHarness = Effect.fn("VendorCliInstallation.test.makeHarness")(function* (script: string) {
  const fs = yield* FileSystem.FileSystem;
  const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-vendor-install-" });
  const scriptPath = `${home}/install.sh`;
  yield* fs.writeFileString(scriptPath, script.replaceAll("$T3_TEST_HOME", home));
  const service = yield* VendorCliInstallation.make({
    scriptCommand: () => ({ command: "/bin/sh", args: [scriptPath] }),
  }).pipe(Effect.provideService(HostProcess.HomeDirectory, home));
  // Only the tools the fixtures use, so a real CLI on this machine never answers the verify.
  const tools = `${home}/tools`;
  yield* fs.makeDirectory(tools);
  for (const tool of ["cat", "chmod", "mkdir", "sleep", "touch"]) {
    const target = (yield* fs.exists(`/bin/${tool}`)) ? `/bin/${tool}` : `/usr/bin/${tool}`;
    yield* fs.symlink(target, `${tools}/${tool}`);
  }
  const env = yield* withVendorCliInstallPath({ HOME: home, PATH: tools }).pipe(
    Effect.provideService(HostProcess.HomeDirectory, home),
  );
  const finished = (driver: VendorCliInstallDriver, operationId: string | null) =>
    service.changes(driver).pipe(
      Stream.filter((state) => state.operationId === operationId && isTerminal(state)),
      Stream.runHead,
      Effect.map(Option.getOrThrow),
    );
  return { fs, home, service, env, finished };
});

// Every case runs a POSIX shell script.
describe.skipIf(HostProcess.Platform.defaultValue() === "win32")("VendorCliInstallation", () => {
  it.live("runs the vendor script and finds the CLI it put in ~/.local/bin", () =>
    Effect.gen(function* () {
      const { home, service, env } = yield* makeHarness(
        `mkdir -p "$HOME/.local/bin"\ncat > "$HOME/.local/bin/claude" <<'EOF'\n${claudeCli}EOF\nchmod +x "$HOME/.local/bin/claude"\n`,
      );
      const phases: Array<ProviderInstallState["phase"]> = [];
      const subscribed = yield* Deferred.make<void>();
      const watching = yield* service.changes("claudeAgent").pipe(
        Stream.tap((state) =>
          Effect.sync(() => phases.push(state.phase)).pipe(
            Effect.andThen(Deferred.succeed(subscribed, undefined)),
          ),
        ),
        Stream.filter((state) => isTerminal(state)),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
        Effect.forkScoped,
      );
      yield* Deferred.await(subscribed);
      const started = yield* service.start({ driver: "claudeAgent", env });
      const done = yield* Fiber.join(watching);
      assert.strictEqual(done.operationId, started.operationId);
      assert.deepInclude(done, {
        driver: ProviderDriverKind.make("claudeAgent"),
        phase: "succeeded",
        source: "local",
        executablePath: `${home}/.local/bin/claude`,
        installedVersion: "2.1.400",
      });
      assert.includeMembers(phases, ["downloading", "verifying", "succeeded"]);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.live("uses the official package digest to reject a bad mirror before installing the CLI", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped();
      yield* fs.makeDirectory(directory + "/package");
      yield* fs.writeFileString(directory + "/package/claude", claudeCli);
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const file = directory + "/agent.tgz";
      yield* spawner.exitCode(
        ChildProcess.make("tar", ["-czf", file, "-C", directory, "package/claude"]),
      );
      const bytes = yield* fs.readFile(file);
      const digest = yield* Digest.Digest;
      const integrity =
        "sha512-" + Base64.encode(yield* digest.digest(Digest.sha512, bytes).pipe(Effect.orDie));
      const requests: string[] = [];
      const { home, service, env, finished } = yield* makeHarness("exit 1").pipe(
        Effect.provideService(HostProcess.Platform, "darwin"),
        Effect.provideService(HostProcess.Architecture, "arm64"),
        Effect.provideService(
          HttpClient.HttpClient,
          HttpClient.make((request) => {
            requests.push(new URL(request.url).hostname);
            const body = request.url.endsWith("/latest")
              ? JSON.stringify({
                  name: "@anthropic-ai/claude-code-darwin-arm64",
                  version: "2.1.400",
                  dist: { integrity },
                })
              : request.url.startsWith("https://registry.npmmirror.com/")
                ? "broken"
                : bytes;
            return Effect.succeed(HttpClientResponse.fromWeb(request, new Response(body)));
          }),
        ),
      );
      const started = yield* service.start({ driver: "claudeAgent", env });
      const done = yield* finished("claudeAgent", started.operationId);
      assert.deepInclude(done, { phase: "succeeded", installedVersion: "2.1.400" });
      assert.deepEqual(requests, [
        "registry.npmjs.org",
        "registry.npmmirror.com",
        "registry.npmjs.org",
      ]);
      assert.isFalse(yield* fs.exists(home + "/.local/bin/claude"));
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.live("never reruns the script while a usable CLI is on PATH", () =>
    Effect.gen(function* () {
      const { fs, home, service, env, finished } = yield* makeHarness(
        `touch "$T3_TEST_HOME/script-ran"\n`,
      );
      yield* fs.makeDirectory(`${home}/.local/bin`, { recursive: true });
      yield* fs.writeFileString(`${home}/.local/bin/claude`, claudeCli, { mode: 0o755 });
      const started = yield* service.start({ driver: "claudeAgent", env });
      assert.strictEqual((yield* finished("claudeAgent", started.operationId)).phase, "succeeded");
      assert.isFalse(yield* fs.exists(`${home}/script-ran`));
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.live("fails with the exit code and none of the script's output", () =>
    Effect.gen(function* () {
      const { service, env, finished } = yield* makeHarness(
        `echo "Downloading https://downloads.example/cli?token=hunter2"\necho "Proxy http://alice:hunter3@proxy.example:8080 refused"\necho "Unsupported platform" >&2\nexit 3\n`,
      );
      const started = yield* service.start({ driver: "codex", env });
      const done = yield* finished("codex", started.operationId);
      assert.strictEqual(done.phase, "failed");
      assert.isUndefined(done.logTail);
      // Every subscriber sees this message, so it names the CLI and the exit code only.
      assert.strictEqual(done.message, "The Codex installer failed (exit code 3).");
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.live.each([
    { output: "curl: (28) Failed to connect", reason: "network_timeout" },
    { output: "npm error code EACCES", reason: "permission_denied" },
    { output: "npm: command not found", reason: "missing_node_or_npm" },
    { output: "npm error 404 Not Found", reason: "other" },
  ])("returns $reason with a bounded sanitized diagnostic tail", ({ output, reason }) =>
    Effect.gen(function* () {
      const { service, env, finished } = yield* makeHarness(
        `printf '%2200s' x >&2\necho 'https://alice:hunter2@example.com/?token=hidden' >&2\necho "Authorization: Bearer abc123" >&2\necho "${output}" >&2\nexit 1\n`,
      );
      const started = yield* service.start({ driver: "trae", env });
      const done = yield* finished("trae", started.operationId);
      assert.strictEqual(done.phase, "failed");
      assert.strictEqual(done.failureReason, reason);
      assert.include(done.logTail, output);
      assert.isAtMost(done.logTail!.length, 2000);
      assert.notMatch(JSON.stringify(done), /hunter2|hidden|abc123/);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.live.each([
    "apiKey",
    "token",
    "API_KEY",
    "X-Api-Key",
    "accessToken",
    "refresh_token",
    "clientSecret",
    "Authorization",
  ])("redacts quoted JSON credentials in %s without losing the error", (key) =>
    Effect.gen(function* () {
      const output = JSON.stringify({
        credentials: { [key]: 'qaOnlyUnknown12345"stillPrivate' },
        message: "Failed to fetch package",
      });
      const { service, env, finished } = yield* makeHarness(
        `printf '%s\\n' '${output}' >&2\nexit 1\n`,
      );
      const started = yield* service.start({ driver: "trae", env });
      const done = yield* finished("trae", started.operationId);
      assert.strictEqual(done.phase, "failed");
      assert.notMatch(done.logTail!, /qaOnlyUnknown12345|stillPrivate/);
      assert.include(done.logTail, "Failed to fetch package");
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.live("fails before running npm when the host lacks Node or npm", () =>
    Effect.gen(function* () {
      const { service, env, finished, fs, home } = yield* makeHarness('touch "$HOME/ran"');
      const started = yield* service.start({ driver: "qoder-cn", env });
      assert.deepInclude(yield* finished("qoder-cn", started.operationId), {
        phase: "failed",
        failureReason: "missing_node_or_npm",
      });
      assert.isFalse(yield* fs.exists(home + "/ran"));
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.live(
    "retries a failed Qoder download with the other registry and checks its Node requirement",
    () =>
      Effect.gen(function* () {
        const mirrorStarted = yield* Deferred.make<void>();
        const { fs, home, env, service, finished } = yield* makeHarness("exit 1").pipe(
          Effect.provideService(
            HttpClient.HttpClient,
            HttpClient.make((request) => {
              const mirror = new URL(request.url).hostname === "registry.npmmirror.com";
              const body = JSON.stringify({
                name: "@qodercn-ai/qoderclicn",
                version: mirror ? "1.1.0" : "1.0.0",
                engines: { node: mirror ? "^24.2.0 || >=26.1.0" : ">=20" },
              });
              const response = HttpClientResponse.fromWeb(request, new Response(body));
              if (!mirror) return Deferred.await(mirrorStarted).pipe(Effect.as(response));
              return Deferred.succeed(mirrorStarted, undefined).pipe(
                Effect.flatMap((first) => (first ? Effect.never : Effect.succeed(response))),
              );
            }),
          ),
        );
        yield* fs.writeFileString(home + "/tools/node", "#!/bin/sh\necho v22.0.0\n", {
          mode: 0o755,
        });
        yield* fs.writeFileString(
          home + "/tools/npm",
          `#!/bin/sh
if [ "$1" = config ]; then
  echo registry=https://registry.npmjs.org/
  echo @qodercn-ai:registry=undefined
  exit 0
fi
echo "$*" >> "$HOME/attempts"
exit 1
`,
          { mode: 0o755 },
        );
        const started = yield* service.start({ driver: "qoder-cn", env });
        assert.deepInclude(yield* finished("qoder-cn", started.operationId), {
          phase: "failed",
          requiredNodeVersion: "^24.2.0 || >=26.1.0",
        });
        const attempts = yield* fs.readFileString(home + "/attempts");
        assert.include(attempts, "--registry=https://registry.npmjs.org");
        assert.notInclude(attempts, "npmmirror");
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.live("cancel stops the script and the processes it started", () =>
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const { fs, home, service, env, finished } = yield* makeHarness(
        `sleep 600 &\necho $! > "$T3_TEST_HOME/ready"\nwait\n`,
      );
      // A FIFO, so the test reads the pid once the script wrote it, without polling.
      yield* spawner.exitCode(ChildProcess.make("mkfifo", [`${home}/ready`]));
      const started = yield* service.start({ driver: "antigravity", env });
      const pid = Number((yield* fs.readFileString(`${home}/ready`)).trim());
      const cancelled = yield* service.cancel("antigravity", started.operationId!);
      assert.strictEqual(cancelled.phase, "cancelled");
      assert.strictEqual((yield* finished("antigravity", started.operationId)).phase, "cancelled");
      assert.throws(() => process.kill(pid, 0));
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.live("hands a failed script to the fallback under the same operation", () =>
    Effect.gen(function* () {
      const { service, env, finished } = yield* makeHarness("exit 1\n");
      const fallbackState = yield* SubscriptionRef.make<ProviderInstallState>({
        driver: ProviderDriverKind.make("antigravity"),
        operationId: null,
        phase: "idle",
        downloadedBytes: 0,
        totalBytes: null,
        version: null,
        installedVersion: null,
        canRemove: false,
        message: null,
      });
      const fallback: VendorCliInstallation.VendorCliFallback = {
        start: SubscriptionRef.updateAndGet(fallbackState, (state) => ({
          ...state,
          operationId: "managed-1",
          phase: "downloading" as const,
        })).pipe(
          Effect.tap(() =>
            SubscriptionRef.update(fallbackState, (state) => ({
              ...state,
              phase: "succeeded" as const,
              source: "managed" as const,
              installedVersion: "1.5.8",
              executablePath: "/managed/agy",
              canRemove: true,
            })).pipe(Effect.forkDetach),
          ),
        ),
        state: SubscriptionRef.get(fallbackState),
        changes: SubscriptionRef.changes(fallbackState),
        cancel: () => Effect.void,
      };
      const started = yield* service.start({
        driver: "antigravity",
        env,
        verify: Effect.fail(
          new VendorCliInstallation.VendorCliInstallationError({
            driver: "antigravity",
            operation: "verify",
            detail: "No compatible CLI.",
          }),
        ),
        fallback,
      });
      const done = yield* finished("antigravity", started.operationId);
      assert.deepInclude(done, {
        phase: "succeeded",
        source: "managed",
        installedVersion: "1.5.8",
        executablePath: "/managed/agy",
        canRemove: true,
      });
      const supersededBy = Effect.fnUntraced(function* (
        operationId: string | null,
        change: (state: ProviderInstallState) => ProviderInstallState,
      ) {
        yield* finished("antigravity", operationId);
        const idle = yield* service.changes("antigravity").pipe(
          Stream.filter((state) => state.phase === "idle"),
          Stream.runHead,
          Effect.forkScoped({ startImmediately: true }),
        );
        yield* SubscriptionRef.update(fallbackState, change);
        yield* Fiber.join(idle);
      });
      // A later managed remove supersedes the result, so Settings stops offering Remove.
      yield* supersededBy(started.operationId, (state) => ({
        ...state,
        operationId: null,
        phase: "idle" as const,
        canRemove: false,
      }));
      // The same holds for a script install next to an older managed runtime, whose remove and
      // update checks leave its operation id unchanged.
      yield* SubscriptionRef.update(fallbackState, (state) => ({
        ...state,
        canRemove: true,
        installedVersion: "1.5.7",
      }));
      const verify = Effect.succeed({ executablePath: "/usr/local/bin/agy", version: "1.6.0" });
      const local = yield* service.start({
        driver: "antigravity",
        env: { ...env, RUN: "local" },
        verify,
        fallback,
      });
      yield* supersededBy(local.operationId, (state) => ({
        ...state,
        canRemove: false,
        installedVersion: null,
      }));
      const checked = yield* service.start({
        driver: "antigravity",
        env: { ...env, RUN: "checked" },
        verify,
        fallback,
      });
      yield* supersededBy(checked.operationId, (state) => ({ ...state, version: "1.6.1" }));
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.live("joins a running install and refuses one with another environment", () =>
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const { fs, home, service, env, finished } = yield* makeHarness(
        `[ -e "$T3_TEST_HOME/ran" ] && exit 0\ntouch "$T3_TEST_HOME/ran"\necho ready > "$T3_TEST_HOME/ready"\nread _ < "$T3_TEST_HOME/gate"\nmkdir -p "$HOME/.local/bin"\ncat > "$HOME/.local/bin/claude" <<'EOF'\n${claudeCli}EOF\nchmod +x "$HOME/.local/bin/claude"\n`,
      );
      yield* spawner.exitCode(ChildProcess.make("mkfifo", [`${home}/gate`, `${home}/ready`]));
      const first = yield* service.start({ driver: "claudeAgent", env });
      yield* fs.readFileString(`${home}/ready`);
      const joined = yield* service.start({ driver: "claudeAgent", env });
      assert.strictEqual(joined.operationId, first.operationId);
      // Without the vendor folder on PATH, the CLI the script installs stays out of reach.
      const other = { HOME: home, PATH: `${home}/empty` };
      const refused = yield* Effect.flip(service.start({ driver: "claudeAgent", env: other }));
      assert.strictEqual(
        refused.message,
        "Another Claude Code install is running on this computer. Try again when it finishes.",
      );
      yield* Effect.flip(service.cancel("codex", first.operationId!));
      const firstDone = yield* finished("claudeAgent", first.operationId).pipe(
        Effect.forkScoped({ startImmediately: true }),
      );
      yield* fs.writeFileString(`${home}/gate`, "go\n");
      assert.strictEqual((yield* Fiber.join(firstDone)).phase, "succeeded");
      // Afterwards it verifies on its own PATH; the first install's success never covers it.
      const later = yield* service.start({ driver: "claudeAgent", env: other });
      assert.strictEqual((yield* finished("claudeAgent", later.operationId)).phase, "failed");
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );
});

describe("DeepSeek private installation", () => {
  it.live("switches registries on a silent request but keeps a slow npm transfer alive", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* fs.makeTempDirectoryScoped();
      const npm = home + "/npm.mjs";
      // Advance only the subprocess clock. Real HTTP requests stay on loopback.
      const clock = `
        import {mock} from "node:test";
        mock.timers.enable({apis:["setInterval"]});
        let elapsed = 0;
        Object.defineProperty(performance, "now", {value: () => elapsed});
        globalThis.advance = ms => { elapsed += ms; mock.timers.tick(ms) };
      `;
      yield* fs.writeFileString(
        npm,
        `
        import http from "node:http";
        import fs from "node:fs";
        if (process.argv[2] === "config") {
          console.log("registry=https://registry.npmjs.org/");
          console.log("@deepseek-ai:registry=undefined");
        } else if (process.argv[2] === "ci") {
          const directory = process.argv[process.argv.indexOf("--prefix")+1];
          const tree = JSON.parse(fs.readFileSync(directory + "/package-lock.json","utf8"));
          delete tree.packages[""];
          fs.mkdirSync(directory + "/node_modules",{recursive:true});
          fs.writeFileSync(directory + "/node_modules/.package-lock.json",JSON.stringify(tree));
          const registry = process.argv.find(arg => arg.startsWith("--registry="));
          const first = !fs.existsSync("first");
          fs.writeFileSync(first ? "first" : "second", registry);
          const server = http.createServer((_req, res) => {
            if (first) advance(100000);
            res.write("a");
          });
          server.listen(0, "127.0.0.1", () => {
            const req = http.get("http://127.0.0.1:" + server.address().port, res => {
              res.once("data", () => {
                advance(60000);
                advance(60000);
                req.destroy();
                server.close();
              });
            });
          });
        }
      `,
      );
      const install = yield* VibeBossNpmInstall.make().pipe(
        Effect.provideService(HostProcess.HomeDirectory, home),
        Effect.provideService(
          HttpClient.HttpClient,
          HttpClient.make((request) =>
            Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                Response.json({ name: "@deepseek-ai/dsh", version: "0.4.0" }),
              ),
            ),
          ),
        ),
      );
      const result = yield* install(
        "deepseek",
        {
          HOME: home,
          USERPROFILE: home,
          NODE_OPTIONS: "--import=data:text/javascript," + encodeURIComponent(clock),
        },
        { node: process.execPath, npm, prefix: home },
      );
      assert.isNull(result);
      assert.sameMembers(
        [yield* fs.readFileString(home + "/first"), yield* fs.readFileString(home + "/second")],
        ["--registry=https://registry.npmjs.org", "--registry=https://registry.npmmirror.com"],
      );
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.live("retries a broken tarball and never rebuilds an incomplete platform tree", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* fs.makeTempDirectoryScoped();
      const npm = home + "/npm.mjs";
      yield* fs.writeFileString(
        npm,
        `
        import fs from "node:fs";
        const [action, ...args] = process.argv.slice(2);
        if (action === "config") {
          console.log("registry=https://registry.npmjs.org/");
          console.log("@deepseek-ai:registry=undefined");
        } else if (action === "ci" && args.includes("--ignore-scripts")) {
          const directory = args[args.indexOf("--prefix") + 1];
          const lock = JSON.parse(fs.readFileSync(directory + "/package-lock.json","utf8"));
          const pkg = lock.packages["node_modules/@deepseek-ai/dsh"];
          fs.appendFileSync("attempts",new URL(pkg.resolved).hostname + " ");
          if (pkg.resolved.startsWith("https://registry.npmmirror.com/")) {
            console.error("npm error code EINTEGRITY");
            process.exit(1);
          }
          // npm ci can exit successfully after dropping a damaged optional dependency.
          delete lock.packages[""];
          delete lock.packages["node_modules/@vscode/ripgrep-win32-x64"];
          fs.mkdirSync(directory + "/node_modules",{recursive:true});
          fs.writeFileSync(directory + "/node_modules/.package-lock.json",JSON.stringify(lock));
        } else fs.writeFileSync("ran", action);
      `,
      );
      const install = yield* VibeBossNpmInstall.make().pipe(
        Effect.provideService(HostProcess.HomeDirectory, home),
        Effect.provideService(
          HttpClient.HttpClient,
          HttpClient.make((request) => {
            assert.equal(request.method, "HEAD");
            return Effect.succeed(HttpClientResponse.fromWeb(request, new Response()));
          }),
        ),
      );
      const result = yield* install(
        "deepseek",
        { HOME: home, USERPROFILE: home },
        { node: process.execPath, npm, prefix: home },
      );
      assert.equal(
        (yield* fs.readFileString(home + "/attempts")).trim(),
        "registry.npmmirror.com registry.npmjs.org",
      );
      assert.deepInclude(result, { phase: "failed", failureReason: "checksum" });
      assert.isFalse(yield* fs.exists(home + "/ran"));
    }).pipe(
      Effect.provideService(HostProcess.Platform, "win32"),
      Effect.provideService(HostProcess.Architecture, "x64"),
      Effect.scoped,
      Effect.provide(testLayer),
    ),
  );

  it.effect("can cancel DeepSeek immediately and start a new operation", () =>
    Effect.gen(function* () {
      const service = yield* VendorCliInstallation.make();
      const start = service.start({
        driver: "deepseek",
        env: {},
        resolveVersionCommand: Effect.never,
      });
      const first = yield* start;
      assert.equal((yield* service.cancel("deepseek", first.operationId!)).phase, "cancelled");
      const retry = yield* start;
      assert.notEqual(retry.operationId, first.operationId);
      assert.equal((yield* service.cancel("deepseek", retry.operationId!)).phase, "cancelled");
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.live.each(["missing", "empty", "broken ACP"] as const)(
    "rejects a %s host and checks the runtime archive before extraction",
    (host) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "vb 用户 " });
        const urls: string[] = [];
        const service = yield* VendorCliInstallation.make().pipe(
          Effect.provideService(HostProcess.HomeDirectory, home),
          Effect.provideService(
            HttpClient.HttpClient,
            HttpClient.make((request) => {
              urls.push(request.url);
              return Effect.succeed(
                HttpClientResponse.fromWeb(request, new Response("wrong archive")),
              );
            }),
          ),
        );
        const script = home + "/dummy.cjs";
        yield* fs.writeFileString(
          script,
          host === "empty" ? "" : "if(process.argv.includes('--version')) console.log('0.4.0')",
        );
        yield* service.start({
          driver: "deepseek",
          env: { HOME: home, USERPROFILE: home, PATH: home },
          resolveVersionCommand: Effect.succeed(
            host === "missing"
              ? undefined
              : { command: process.execPath, args: [script, "--version"] },
          ),
        });
        const result = yield* service
          .changes("deepseek")
          .pipe(Stream.filter(isTerminal), Stream.runHead, Effect.map(Option.getOrThrow));
        assert.equal(result.phase, "failed");
        assert.deepEqual(
          urls.map((url) => new URL(url).hostname),
          ["cdn.npmmirror.com", "nodejs.org"],
        );
        assert.equal(result.failureReason, "checksum");
      }).pipe(
        Effect.scoped,
        Effect.provideService(
          HostProcess.Platform,
          HostProcess.Platform.defaultValue() === "win32" ? "win32" : "darwin",
        ),
        Effect.provide(testLayer),
      ),
  );
});

describe("DeepSeek installation lifecycle", () => {
  it.effect(
    "prunes only inactive DeepSeek releases on startup and skips cleanup if the process list is unavailable",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped();
        const root = path.join(home, ".vibeboss", "tools", "vendor", "deepseek");
        const releases = [
          "v-cur123",
          "v-old123",
          "v-tmp123",
          "v-run123",
          "v-new123",
          "v-other",
          "cache",
        ];
        for (const entry of releases)
          yield* fs.makeDirectory(path.join(root, entry), { recursive: true });
        yield* fs.writeFileString(path.join(root, "active"), "v-cur123");
        yield* fs.writeFileString(path.join(root, "v-new123", ".installing"), String(process.pid));
        const start = (running: string | undefined) =>
          pruneDeepSeekReleases().pipe(
            Effect.provideService(HostProcess.HomeDirectory, home),
            Effect.provideService(
              HostProcess.Platform,
              HostProcess.Platform.defaultValue() === "win32" ? "win32" : "darwin",
            ),
            Effect.updateService(ChildProcessSpawner.ChildProcessSpawner, (spawner) => ({
              ...spawner,
              string: () =>
                running === undefined
                  ? Effect.fail(
                      PlatformError.systemError({
                        _tag: "PermissionDenied",
                        module: "ChildProcess",
                        method: "spawn",
                      }),
                    )
                  : Effect.succeed(running + "\ncomplete\n"),
            })),
          );
        yield* start(undefined);
        assert.isTrue(yield* fs.exists(path.join(root, "v-old123")));
        yield* start(path.join(root, "v-run123", "bin", "node"));
        const left = yield* fs.readDirectory(root);
        assert.sameMembers(
          [...left],
          ["v-cur123", "v-run123", "v-new123", "v-other", "cache", "active"],
        );
        yield* start("no managed processes");
        assert.isFalse(yield* fs.exists(path.join(root, "v-run123")));
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("keeps a slow Node download alive after 15 minutes and reports real byte counts", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* fs.makeTempDirectoryScoped();
      const first = yield* Deferred.make<void>();
      let requests = 0;
      const service = yield* VendorCliInstallation.make().pipe(
        Effect.provideService(HostProcess.HomeDirectory, home),
        Effect.provideService(
          HttpClient.HttpClient,
          HttpClient.make((request) => {
            requests++;
            const response = HttpClientResponse.fromWeb(
              request,
              new Response(null, { headers: { "content-length": "128" } }),
            );
            const body = Stream.fromIterable(Array.from({ length: 128 }, (_, n) => n)).pipe(
              Stream.rechunk(1),
              Stream.mapEffect((n) =>
                (n === 0
                  ? Deferred.succeed(first, undefined).pipe(Effect.asVoid)
                  : Effect.sleep("10 seconds")
                ).pipe(Effect.as(new Uint8Array([n]))),
              ),
            );
            return Effect.succeed(Object.defineProperty(response, "stream", { value: body }));
          }),
        ),
      );
      const operation = yield* service.start({
        driver: "deepseek",
        env: { HOME: home, PATH: home, USERPROFILE: home },
        resolveVersionCommand: Effect.undefined,
      });
      yield* Deferred.await(first);
      yield* service.changes("deepseek").pipe(
        Stream.filter((s) => s.downloadedBytes > 0),
        Stream.runHead,
      );
      yield* TestClock.adjust("16 minutes");
      const state = yield* service.state("deepseek");
      assert.equal(requests, 1);
      assert.equal(state.phase, "downloading");
      assert.equal(state.totalBytes, 128);
      assert.isAbove(state.downloadedBytes, 0);
      assert.equal((yield* service.cancel("deepseek", operation.operationId!)).phase, "cancelled");
    }).pipe(
      Effect.scoped,
      Effect.provideService(
        HostProcess.Platform,
        HostProcess.Platform.defaultValue() === "win32" ? "win32" : "darwin",
      ),
      Effect.provide(testLayer),
    ),
  );
  it.effect("allows a cold dsh verification to continue beyond 30 seconds", () =>
    Effect.gen(function* () {
      const { verifyDeepSeek } = yield* Effect.promise(
        () => import("./VibeBossDeepSeekInstallation.ts"),
      );
      const entered = yield* Deferred.make<void>();
      const runner = ChildProcessSpawner.make(() =>
        Deferred.succeed(entered, undefined).pipe(Effect.andThen(Effect.never)),
      );
      const fiber = yield* verifyDeepSeek({ command: "dsh", args: ["--version"] }, {}, ".").pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, runner),
        Effect.result,
        Effect.forkScoped,
      );
      yield* Deferred.await(entered);
      yield* TestClock.adjust("45 seconds");
      assert.isUndefined(fiber.pollUnsafe());
      yield* TestClock.adjust("45 seconds");
      assert.equal((yield* Fiber.join(fiber))._tag, "Failure");
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );
});
