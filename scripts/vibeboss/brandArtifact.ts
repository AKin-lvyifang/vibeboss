import { extractFile, listPackage, uncache } from "@electron/asar";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";

import { copyFile, excludedCopyPath, oldProductCopy } from "./brandCopy.ts";

class BrandArtifactError extends Schema.TaggedError<BrandArtifactError>()("BrandArtifactError", {
  detail: Schema.String,
}) {
  override get message() {
    return this.detail;
  }
}

const checkArtifact = Effect.fn("VibeBoss.checkArtifact")(function* (artifact: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const matches: string[] = [];
  let files = 0;
  const check = (name: string, content: string) => {
    files++;
    if (oldProductCopy(name, content)) matches.push(name);
  };

  const scanAsar = (archive: string) =>
    Effect.try({
      try() {
        try {
          for (const entry of listPackage(archive, { isPack: false })) {
            const file = entry.replace(/^[/\\]/, "");
            if (!copyFile.test(file) || excludedCopyPath.test(file)) continue;
            check(`${path.basename(archive)}/${file}`, extractFile(archive, file).toString("utf8"));
          }
        } finally {
          uncache(archive);
        }
      },
      catch: (cause) =>
        new BrandArtifactError({ detail: `Could not inspect ${archive}: ${String(cause)}` }),
    });

  let directory = path.resolve(artifact);
  if (directory.endsWith(".zip")) {
    const out = yield* fs.makeTempDirectoryScoped({ prefix: "vibeboss-brand-" });
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const code = yield* spawner.exitCode(
      ChildProcess.make("unzip", [
        "-qjo",
        directory,
        "*.app/Contents/Info.plist",
        "*.app/Contents/Resources/app.asar",
        "-d",
        out,
      ]),
    );
    if (code !== 0)
      return yield* new BrandArtifactError({
        detail: "Expected a macOS ZIP with Info.plist and app.asar.",
      });
    directory = out;
  }

  if (directory.endsWith(".asar")) yield* scanAsar(directory);
  else {
    const directories = [directory];
    for (const dir of directories) {
      for (const item of yield* fs.readDirectoryEntries(dir)) {
        const name = path.join(dir, item.name);
        const relative = path.relative(directory, name);
        if (excludedCopyPath.test(relative) || item.name === "Frameworks") continue;
        if (item.type === "Directory") directories.push(name);
        else if (item.type === "File" && item.name.endsWith(".asar")) yield* scanAsar(name);
        else if (item.type === "File" && copyFile.test(item.name))
          check(relative, yield* fs.readFileString(name));
      }
    }
  }
  if (files === 0)
    return yield* new BrandArtifactError({ detail: "No application resources were found." });
  return { matches, files };
});

export const verifyBrandArtifact = (artifact: string) =>
  Effect.runPromise(
    checkArtifact(artifact).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
