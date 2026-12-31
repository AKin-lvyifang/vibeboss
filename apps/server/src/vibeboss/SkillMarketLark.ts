// oxlint-disable-next-line effecttsgo/node-builtin-import -- lark-cli exports its embedded files via stdout.
import * as NodeChildProcess from "node:child_process";
import { VibeBossError } from "@t3tools/contracts/vibeboss";
import { MarketError, type MarketSkill } from "@t3tools/contracts/vibebossMarket";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { validPath, type Package } from "./SkillMarketFiles.ts";
const fail = (detail: string) => (cause: unknown) => new VibeBossError({ detail, cause });
const larkCli = Effect.fn("SkillMarketLark.larkCli")(function* (args: ReadonlyArray<string>) {
  const resolved = yield* resolveSpawnCommand("lark-cli", args);
  return yield* Effect.tryPromise({
    try: (signal) =>
      new Promise<string>((resolve, reject) => {
        NodeChildProcess.execFile(
          resolved.command,
          resolved.args,
          {
            shell: resolved.shell,
            windowsHide: true,
            signal,
            timeout: 10_000,
            maxBuffer: 8 * 1024 * 1024,
            encoding: "utf8",
          },
          (error, stdout) => (error ? reject(error) : resolve(stdout)),
        );
      }),
    catch: fail("运行 lark-cli 失败"),
  });
});

const LarkSkillList = Schema.fromJsonString(
  Schema.Struct({
    skills: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        description: Schema.optional(Schema.String),
        version: Schema.optional(Schema.String),
      }),
    ),
  }),
);
const LarkSkillDir = Schema.fromJsonString(
  Schema.Struct({
    entries: Schema.Array(Schema.Struct({ path: Schema.String, is_dir: Schema.Boolean })),
  }),
);
const decodeLarkSkillList = Schema.decodeUnknownEffect(LarkSkillList);
const decodeLarkSkillDir = Schema.decodeUnknownEffect(LarkSkillDir);

/** Skills lark-cli carries, keyed by name; null when the CLI is missing. */
export const index = larkCli(["skills", "list"]).pipe(
  Effect.flatMap(decodeLarkSkillList),
  Effect.map((list) => new Map(list.skills.map((skill) => [skill.name, skill]))),
  Effect.timeout("10 seconds"),
  Effect.orElseSucceed(() => null),
);
export type Index = Effect.Success<typeof index>;
const larkSkillFiles: (
  path: string,
) => Effect.Effect<Array<[string, string]>, VibeBossError | Schema.SchemaError> = Effect.fn(
  "SkillMarketLark.larkSkillFiles",
)(function* (path: string) {
  const listing = yield* decodeLarkSkillDir(yield* larkCli(["skills", "list", path]));
  // lark-cli embeds its skills in the binary and has no bulk export: one process per file.
  const parts = yield* Effect.forEach(
    listing.entries,
    (entry) =>
      entry.is_dir
        ? larkSkillFiles(entry.path)
        : larkCli(["skills", "read", entry.path]).pipe(
            Effect.map((text): Array<[string, string]> => [[entry.path, text]]),
          ),
    { concurrency: 8 },
  );
  return parts.flat();
});

type Lark = Extract<MarketSkill, { via: "lark-cli" }>;
export function members(skill: Pick<Lark, "members" | "renamed">, list: Index) {
  return skill.members.flatMap(({ id }) => {
    const names =
      !list || list.has(id) ? [id] : (skill.renamed?.[id] ?? []).filter((old) => list.has(old));
    return names.map((folder) => ({
      folder,
      ...(list ? { version: list.get(folder)?.version ?? "" } : {}),
    }));
  });
}

export const read = Effect.fn("SkillMarketLark.read")(function* (skill: Lark, list: Index) {
  const notFound = new MarketError({ reason: "not_found" });
  const selected = members(skill, list);
  if (!list || !selected.length) return yield* new MarketError({ reason: "not_found" });
  return yield* Effect.forEach(
    selected,
    ({ folder, version }) =>
      Effect.gen(function* () {
        const files = new Map<string, Uint8Array>();
        const bad = new MarketError({ reason: "bad_package" });
        for (const [name, text] of yield* larkSkillFiles(folder).pipe(
          Effect.mapError(() => notFound),
        )) {
          const relative = name.slice(folder.length + 1);
          if (!name.startsWith(folder + "/") || !validPath(relative) || files.has(relative))
            return yield* bad;
          files.set(relative, Buffer.from(text));
        }
        if (!files.has("SKILL.md")) return yield* bad;
        return { folder, version: version ?? "", files } satisfies Package;
      }),
    { concurrency: 4 },
  );
});
