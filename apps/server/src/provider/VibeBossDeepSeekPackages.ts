import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as HostProcess from "@t3tools/shared/HostProcess";
import project from "./vibeboss-dsh/package.json" with { type: "json" };
import lock from "./vibeboss-dsh/package-lock.json" with { type: "json" };

export const deepSeekVersion = project.dependencies["@deepseek-ai/dsh"];
const installedPackages = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      packages: Schema.Record(
        Schema.String,
        Schema.Struct({ version: Schema.String, integrity: Schema.String }),
      ),
    }),
  ),
);
const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
interface LockedPackage {
  readonly name?: string;
  readonly resolved?: string;
  readonly version?: string;
  readonly integrity?: string;
  readonly optional?: boolean;
  readonly os?: ReadonlyArray<string>;
  readonly cpu?: ReadonlyArray<string>;
}
const packages: Readonly<Record<string, LockedPackage>> = lock.packages;

// Keep npm's own node_modules separate: ci deletes the project's tree on each attempt.
export const prepareDeepSeekProject = Effect.fn("DeepSeek.prepareProject")(function* (
  prefix: string,
  registry: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const arch = yield* HostProcess.Architecture;
  const directory = path.join(prefix, "dsh");
  yield* fs.makeDirectory(directory, { recursive: true });
  yield* fs.writeFileString(path.join(directory, "package.json"), yield* encode(project));
  // npm's replace-registry-host drops a private registry's path prefix.
  const source = Object.fromEntries(
    Object.entries(packages).map(([key, entry]) => [
      key,
      entry.resolved
        ? {
            ...entry,
            resolved: entry.resolved.replace("https://registry.npmjs.org/", () => registry + "/"),
          }
        : entry,
    ]),
  );
  yield* fs.writeFileString(
    path.join(directory, "package-lock.json"),
    yield* encode({ ...lock, packages: source }),
  );
  const verify = Effect.gen(function* () {
    // npm silently discards failed optional downloads, including integrity failures.
    // Check the actual tree before letting any package run a lifecycle script.
    const installed = yield* fs
      .readFileString(path.join(directory, "node_modules", ".package-lock.json"))
      .pipe(Effect.flatMap(installedPackages));
    for (const [key, entry] of Object.entries(installed.packages)) {
      const expected = packages[key];
      if (!expected || expected.version !== entry.version || expected.integrity !== entry.integrity)
        return false;
    }
    for (const [key, entry] of Object.entries(packages)) {
      if (!key || installed.packages[key]) continue;
      // Platform-neutral optional transitive dependencies can belong solely to another OS.
      if (
        !entry.optional ||
        (entry.os?.includes(platform) && (!entry.cpu || entry.cpu.includes(arch)))
      )
        return false;
    }
    return true;
  });
  return { directory, verify };
});
