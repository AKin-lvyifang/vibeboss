import { cliArchiveTarCommand } from "@t3tools/shared/cliRelease";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { makeAgentDownload } from "@t3tools/shared/VibeBossAgentDownload";
import { vendorPackageDirectory } from "@t3tools/shared/vendorCliInstall";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

const metadata = Schema.Struct({
  name: Schema.String,
  version: Schema.String.check(
    Schema.isPattern(/^\d+\.\d+\.\d+(?:-(?:darwin|linux|win32)-(?:arm64|x64))?$/u),
  ),
  dist: Schema.Struct({
    integrity: Schema.String.check(Schema.isPattern(/^sha512-[A-Za-z0-9+/]{86}==$/u)),
  }),
});

export const make = Effect.fn("VibeBossVendorPackage.make")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const http = HttpClient.withScope(yield* HttpClient.HttpClient);
  const download = yield* makeAgentDownload();
  const platform = yield* HostProcess.Platform;
  const home = yield* HostProcess.HomeDirectory;
  const cpu = yield* HostProcess.Architecture;
  const musl = platform === "linux" && (yield* HostProcess.LinuxLibc) === "musl";
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const lookup = Effect.fn("VibeBossVendorPackage.lookup")(
    function* (name: string, version = "latest") {
      const response = yield* http
        .get(`https://registry.npmjs.org/${name}/${version}`)
        .pipe(Effect.flatMap(HttpClientResponse.filterStatusOk));
      const data = yield* response.json.pipe(Effect.flatMap(Schema.decodeUnknownEffect(metadata)));
      if (data.name !== name || (version !== "latest" && data.version !== version))
        return undefined;
      return data;
    },
    Effect.scoped,
    Effect.timeout("10 seconds"),
    Effect.retry({ times: 1 }),
  );

  // Use the official registry for integrity, even when the much larger tarball comes from a mirror.
  return Effect.fn("VibeBossVendorPackage.install")(
    function* (
      driver: "codex" | "claudeAgent",
      env: NodeJS.ProcessEnv,
      progress: (bytes: number, total: number | null) => Effect.Effect<void>,
    ) {
      if ((cpu !== "arm64" && cpu !== "x64") || !["linux", "darwin", "win32"].includes(platform))
        return false;
      if (driver === "codex" && env.CODEX_RELEASE && env.CODEX_RELEASE !== "latest") return false;
      const destination = vendorPackageDirectory(driver, { platform, home, env });
      if (!path.isAbsolute(destination) || (yield* fs.exists(destination))) return false;
      const windows = platform === "win32";
      const codex = driver === "codex";
      const name = codex
        ? "@openai/codex"
        : `@anthropic-ai/claude-code-${platform}-${cpu}${musl ? "-musl" : ""}`;
      const latest = yield* lookup(name);
      if (!latest || latest.version.includes("-")) return false;
      const info = codex ? yield* lookup(name, `${latest.version}-${platform}-${cpu}`) : latest;
      if (!info) return false;
      const digest = yield* Effect.fromResult(Base64.decode(info.dist.integrity.slice(7)));
      const parent = path.dirname(destination);
      yield* fs.makeDirectory(parent, { recursive: true });
      const staging = yield* fs.makeTempDirectoryScoped({ directory: parent, prefix: ".install-" });
      const archive = path.join(staging, "agent.tgz");
      yield* download({
        url: `https://registry.npmmirror.com/${name}/-/${path.basename(name)}-${info.version}.tgz`,
        path: archive,
        checksum: Hex.encode(digest),
        maxBytes: 512 * 1024 * 1024,
        timeout: "15 minutes",
        progress,
      });

      const machine = cpu === "arm64" ? "aarch64" : "x86_64";
      const system = windows
        ? "pc-windows-msvc"
        : platform === "darwin"
          ? "apple-darwin"
          : "unknown-linux-musl";
      const executable = (codex ? "codex" : "claude") + (windows ? ".exe" : "");
      const source = codex ? `package/vendor/${machine}-${system}` : `package/${executable}`;
      const tar = cliArchiveTarCommand(platform, env);
      const code = yield* spawner
        .exitCode(
          ChildProcess.make(tar, ["-xzf", archive, "-C", staging, source], {
            stdin: "ignore",
            stdout: "ignore",
            stderr: "ignore",
          }),
        )
        .pipe(Effect.timeout("2 minutes"));
      if (Number(code) !== 0) return false;
      const root = codex ? path.join(staging, source) : path.join(staging, "runtime");
      const bin = path.join(root, "bin", executable);
      if (!codex) {
        yield* fs.makeDirectory(path.dirname(bin), { recursive: true });
        yield* fs.rename(path.join(staging, source), bin);
      }
      if ((yield* fs.stat(bin)).type !== "File") return false;
      if (!windows) yield* fs.chmod(bin, 0o755);
      const output = yield* spawner
        .string(
          ChildProcess.make(bin, ["--version"], {
            cwd: staging,
            stdin: "ignore",
            env,
            extendEnv: false,
          }),
        )
        .pipe(Effect.timeout("30 seconds"));
      if (!output.split(/\s+/u).includes(latest.version)) return false;
      yield* fs.rename(root, destination);
      return true;
    },
    Effect.scoped,
    Effect.orElseSucceed(() => false),
  );
});
