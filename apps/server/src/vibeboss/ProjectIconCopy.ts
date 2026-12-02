import { isProjectFaviconPath, PROJECT_FAVICON_EXTENSIONS } from "@t3tools/shared/projectFavicon";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { openMediaFile, streamMediaFile } from "../assets/MediaFile.ts";
import { makeIsServerInternalPath } from "../auth/serverInternalPaths.ts";
import { ServerConfig } from "../config.ts";
import { isWithinRoot } from "../workspace/KnownWorkspaces.ts";

const maxBytes = 10 * 1024 * 1024;
const tooLarge = "Project icon exceeds the 10 MiB size limit.";

export const makeStoreProjectIcon = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir } = yield* ServerConfig;
  const random = yield* SecureRandom.SecureRandom.pipe(Effect.provide(SecureRandom.layerWebCrypto));
  const directory = path.resolve(stateDir, "vibeboss", "project-icons");
  const isInternal = yield* makeIsServerInternalPath;

  return Effect.fn("VibeBoss.storeProjectIcon")(function* (
    workspaceRoot: string,
    selected: string,
  ) {
    if (!isProjectFaviconPath(selected))
      return yield* Effect.fail("Unsupported project icon extension.");
    const source = path.resolve(workspaceRoot, selected);
    const relative = !path.isAbsolute(selected);
    const outside = "The selected project icon is outside the workspace.";
    if (relative && !isWithinRoot(path, source, workspaceRoot)) return yield* Effect.fail(outside);

    const realSource = yield* fs
      .realPath(source)
      .pipe(
        Effect.mapError((error) =>
          error.reason._tag === "NotFound"
            ? "The selected project icon does not exist."
            : "Cannot access the selected project icon.",
        ),
      );
    const extension = PROJECT_FAVICON_EXTENSIONS.find((ext) =>
      realSource.toLowerCase().endsWith(ext),
    );
    if (!extension) return yield* Effect.fail("Unsupported project icon target extension.");
    if (relative) {
      const root = yield* fs
        .realPath(workspaceRoot)
        .pipe(Effect.mapError(() => "Cannot access the workspace."));
      if (!isWithinRoot(path, realSource, root)) return yield* Effect.fail(outside);
    }
    if (yield* isInternal(realSource))
      return yield* Effect.fail("This server file cannot be used as a project icon.");

    const file = yield* openMediaFile(realSource).pipe(
      Effect.mapError(() => "Cannot read the selected project icon."),
    );
    if (!file) return yield* Effect.fail("Select a readable regular file for the project icon.");
    if (file.info.size > maxBytes) return yield* Effect.fail(tooLarge);
    // Keep reading the validated descriptor; bound the read even if the source grows.
    const stream = streamMediaFile(file, 0n, BigInt(maxBytes + 1))!;
    const chunks = yield* Stream.runCollect(stream).pipe(
      Effect.mapError(() => "Cannot read the selected project icon."),
    );
    const bytes = Buffer.concat(chunks);
    if (bytes.length > maxBytes) return yield* Effect.fail(tooLarge);
    const digest = yield* Effect.tryPromise({
      try: () => crypto.subtle.digest("SHA-256", bytes),
      catch: () => "Cannot calculate the project icon hash.",
    });
    const hash = Hex.encode(new Uint8Array(digest));
    return yield* Effect.gen(function* () {
      yield* fs.makeDirectory(directory, { recursive: true });
      const realDirectory = yield* fs.realPath(directory);
      if (realDirectory !== path.join(yield* fs.realPath(stateDir), "vibeboss", "project-icons")) {
        return yield* Effect.fail("Cannot save the icon outside the project icon directory.");
      }
      const destination = path.join(realDirectory, hash + extension);
      if (realSource === destination) return destination;
      const temporary = path.join(realDirectory, `.${yield* random.uuidV4()}.tmp`);
      const scope = yield* Effect.scope;
      // Register cleanup only for our file and close it before the rename on Windows.
      yield* Effect.scoped(
        Effect.gen(function* () {
          const output = yield* fs.open(temporary, { flag: "wx", mode: 0o600 });
          yield* Scope.addFinalizer(
            scope,
            fs.remove(temporary, { force: true }).pipe(Effect.ignore({ log: true })),
          );
          yield* output.writeAll(bytes);
          yield* output.sync;
        }),
      );
      yield* fs.rename(temporary, destination);
      return destination;
    }).pipe(Effect.mapError(() => "Cannot save the project icon in the server data directory."));
  }, Effect.scoped);
});
