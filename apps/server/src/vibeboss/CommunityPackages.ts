import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ServerConfig from "../config.ts";
import { id } from "./SyncStore.ts";

const uuid = Schema.is(Schema.String.check(Schema.isUUID(4)));

export const makePackageCache = Effect.fn("Community.makePackageCache")(function* (
  kind: "market" | "plugins",
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const dir = path.join(stateDir, "vibeboss", kind, "packages");
  const removeFile = Effect.fnUntraced(function* (file: string) {
    if ((yield* fs.lstat(file)).type === "File") yield* fs.remove(file);
  }, Effect.ignore());
  const prepare = yield* Effect.cached(
    Effect.gen(function* () {
      yield* fs.makeDirectory(dir, { recursive: true });
      for (const name of yield* fs.readDirectory(dir)) {
        const file = path.join(dir, name);
        if (name.startsWith("vb-") && name.endsWith(".tmp") && uuid(name.slice(3, -4)))
          yield* removeFile(file);
        // Earlier skill downloads used mkdtemp and a 6-byte random filename.
        if (kind !== "market" || !/^[a-zA-Z0-9]{6}$/u.test(name)) continue;
        if ((yield* fs.lstat(file)).type !== "Directory") continue;
        for (const child of yield* fs.readDirectory(file))
          if (/^[a-f0-9]{12}\.tmp$/u.test(child)) yield* removeFile(path.join(file, child));
      }
    }),
  );
  const temporary = Effect.acquireRelease(
    Effect.gen(function* () {
      yield* prepare;
      const file = path.join(dir, "vb-" + id() + ".tmp");
      yield* fs.writeFile(file, new Uint8Array(), { flag: "wx", mode: 0o600 });
      return file;
    }),
    removeFile,
  );
  return { dir, prepare, temporary };
});
