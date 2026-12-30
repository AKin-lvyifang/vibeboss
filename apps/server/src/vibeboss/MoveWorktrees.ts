import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ServerConfig from "../config.ts";

const Owner = Schema.Struct({
  worktreePath: Schema.String,
  projectRoot: Schema.String,
  repositoryPath: Schema.String,
  tip: Schema.String,
});
const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Owner));

// The checkout and its Git admin directory can both disappear during storage cleanup.
// Keep only the owner of moved inner checkouts in the server's private state directory.
export const makeMoveWorktrees = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const dir = path.join(config.stateDir, "handoff-worktrees");
  const marker = (cwd: string) => path.join(dir, path.basename(cwd) + ".json");
  const read = (cwd: string) => {
    const name = path.basename(cwd);
    if (!/^handoff-[a-zA-Z0-9_-]+$/.test(name)) return Effect.succeed(null);
    return fs.readFileString(marker(cwd)).pipe(
      Effect.flatMap(decode),
      Effect.map((owner) => (owner.worktreePath === path.resolve(cwd) ? owner : null)),
      Effect.orElseSucceed(() => null),
    );
  };
  const save = (owner: typeof Owner.Type) =>
    fs
      .makeDirectory(dir, { recursive: true })
      .pipe(
        Effect.andThen(
          fs.writeFileString(marker(owner.worktreePath), JSON.stringify(owner), { flag: "wx" }),
        ),
      );
  const forget = (cwd: string) =>
    fs.remove(marker(cwd), { force: true }).pipe(Effect.ignore({ log: true }));
  return { read, save, forget };
});
