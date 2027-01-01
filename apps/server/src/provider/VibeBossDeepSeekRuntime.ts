import { vendorPackageDirectory } from "@t3tools/shared/vendorCliInstall";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

export const makeDeepSeekPaths = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const platform = yield* HostProcess.Platform;
  const windows = platform === "win32";
  // Only the server's home owns managed executables. Never follow an instance's HOME override.
  const root = vendorPackageDirectory("deepseek", { platform, home, env: {} });
  const active = path.join(root, "active");
  const files = (prefix: string) => {
    const modules = path.join(prefix, windows ? "" : "lib", "node_modules");
    const bin = windows ? prefix : path.join(prefix, "bin");
    const dir = path.join(modules, "@deepseek-ai", "dsh");
    return {
      prefix,
      bin,
      node: path.join(bin, windows ? "node.exe" : "node"),
      npm: path.join(modules, "npm/bin/npm-cli.js"),
      script: path.join(dir, "lib/bin.js"),
      manifest: path.join(dir, "package.json"),
    };
  };
  const current = Effect.gen(function* () {
    if (platform !== "darwin" && !windows) return undefined;
    const name = yield* fs.readFileString(active).pipe(Effect.orElseSucceed(() => ""));
    if (!/^v-[a-zA-Z0-9]{6}$/u.test(name)) return undefined;
    const runtime = files(path.join(root, name));
    return (yield* fs.exists(runtime.node)) && (yield* fs.exists(runtime.script))
      ? runtime
      : undefined;
  }).pipe(Effect.orElseSucceed(() => undefined));
  return { root, active, files, current };
});
