// oxlint-disable effecttsgo/node-builtin-import -- unique backup names next to the files being replaced.
import * as NodeCrypto from "node:crypto";
import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { isWithinRoot } from "../workspace/KnownWorkspaces.ts";
import type { Panel } from "./DemoSlots.ts";

const HTML_LIMIT = 10_000_000;
const FOLDER_LIMIT = 100_000_000;

export const refuse = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const isFailure = Schema.is(OrchestratorMcpFailure);
export const fileError = (error: { readonly message: string }) =>
  isFailure(error) ? error : refuse(`Could not read or write the demo files: ${error.message}`);

const ignoredFolder = Effect.fn("DemoFiles.ignoredFolder")(function* (p: Panel, dir: string) {
  yield* p.fs.makeDirectory(dir, { recursive: true });
  if ((yield* p.fs.lstat(dir)).type !== "Directory") return yield* refuse("Invalid demo folder.");
  yield* p.fs.writeFileString(p.path.join(dir, ".gitignore"), "*\n", { flag: "wx" }).pipe(
    Effect.catchIf(
      (error) => error.reason._tag === "AlreadyExists",
      () => Effect.void,
    ),
  );
  return dir;
});

export const preparePanel = Effect.fn("DemoFiles.preparePanel")(function* (p: Panel) {
  yield* ignoredFolder(p, p.path.dirname(p.folder));
  yield* ignoredFolder(p, p.path.join(p.root, ".vibeboss/demo-out"));
}, Effect.mapError(fileError));

// A multi-repository checkout can link its top-level .vibeboss to the parent project.
export const outputRoot = Effect.fn("DemoFiles.outputRoot")(function* (p: Panel, cwd: string) {
  const root = yield* p.fs.realPath(cwd);
  const local = p.path.join(root, ".vibeboss");
  yield* p.fs.makeDirectory(local, { recursive: true });
  const base = yield* p.fs.realPath(local);
  if (
    !isWithinRoot(p.path, base, root) &&
    !isWithinRoot(p.path, base, yield* p.fs.realPath(p.root))
  )
    return yield* refuse("Invalid demo output path.");
  return yield* ignoredFolder(p, p.path.join(base, "demo-out"));
}, Effect.mapError(fileError));

export const readPage = Effect.fn("DemoFiles.readPage")(function* (p: Panel, file: string) {
  const info = yield* p.fs.lstat(file);
  if (info.type !== "File" || Number(info.size) > HTML_LIMIT)
    return yield* refuse("A demo page must be an HTML file no larger than 10 MB.");
  const html = yield* p.fs.readFileString(file);
  if (!html.trim()) return yield* refuse("The demo page is empty.");
  return html;
}, Effect.mapError(fileError));

export const stageSubmission = Effect.fn("DemoFiles.stageSubmission")(function* (
  p: Panel,
  source: { cwd: string; file: string },
) {
  const { fs, path } = p;
  const output = yield* outputRoot(p, source.cwd);
  const folder = path.dirname(path.normalize(source.file));
  if (
    path.dirname(folder) !== path.normalize(".vibeboss/demo-out") ||
    path.basename(source.file) !== "index.html"
  )
    return yield* refuse("Invalid demo output path.");
  const dir = path.join(output, path.basename(folder));
  if (path.dirname(dir) !== output) return yield* refuse("Invalid demo output path.");
  const info = yield* fs.lstat(dir).pipe(
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.succeed(null),
    ),
  );
  const staged = yield* fs.makeTempDirectoryScoped({ directory: p.folder, prefix: ".submit-" });
  const entry = path.join(staged, "index.html");
  if (info === null) {
    // Older members only got the single-file path. Never fall back from an invalid new draft.
    const html = yield* readPage(p, dir + ".html");
    yield* fs.writeFileString(entry, html, { flag: "wx" });
    return { directory: staged, html };
  }
  if (info.type !== "Directory") return yield* refuse("Invalid demo output directory.");
  const pending = [dir];
  let total = 0;
  while (pending.length > 0) {
    const current = pending.pop()!;
    for (const name of yield* fs.readDirectory(current)) {
      const file = path.join(current, name);
      const target = path.join(staged, path.relative(dir, file));
      if (!isWithinRoot(path, file, dir) || !isWithinRoot(path, target, staged))
        return yield* refuse("Invalid demo resource path.");
      const item = yield* fs.lstat(file);
      if (item.type !== "File" && item.type !== "Directory")
        return yield* refuse("Demo folders cannot contain symbolic links or special files.");
      if (name.toLowerCase() === "status.json") continue;
      if (item.type === "Directory") {
        yield* fs.makeDirectory(target);
        pending.push(file);
        continue;
      }
      const size = Number(item.size);
      if (/\.html?$/i.test(name) && size > HTML_LIMIT)
        return yield* refuse("Each demo HTML file must be no larger than 10 MB.");
      total += size;
      if (total > FOLDER_LIMIT) return yield* refuse("The demo folder exceeds 100 MB.");
      yield* fs.copyFile(file, target);
    }
  }
  return { directory: staged, html: yield* readPage(p, entry) };
}, Effect.mapError(fileError));

// Only the renames need to be uninterrupted. Keep backups outside the scoped staging folder
// so even a failed rollback leaves the original files recoverable.
const replace = Effect.fn("DemoFiles.replace")(function* (
  p: Panel,
  staged: string,
  current: string,
  history?: string,
) {
  const { fs, path } = p;
  if (!(yield* fs.exists(current))) return yield* fs.rename(staged, current);
  const backup = path.join(path.dirname(history ?? current), ".backup-" + NodeCrypto.randomUUID());
  const previous = history ?? backup;
  const hadHistory = history !== undefined && (yield* fs.exists(history));
  if (hadHistory) yield* fs.rename(previous, backup);
  const moved = yield* Effect.result(fs.rename(current, previous));
  if (Result.isFailure(moved)) {
    if (hadHistory) yield* fs.rename(backup, previous);
    return yield* moved.failure;
  }
  const installed = yield* Effect.result(fs.rename(staged, current));
  if (Result.isFailure(installed)) {
    yield* fs.rename(previous, current);
    if (hadHistory) yield* fs.rename(backup, previous);
    return yield* installed.failure;
  }
  if (!history || hadHistory)
    yield* fs
      .remove(backup, { recursive: true, force: true })
      .pipe(Effect.catch(() => Effect.logWarning("Could not remove the previous demo backup.")));
}, Effect.uninterruptible);

export const installSubmission = Effect.fn("DemoFiles.installSubmission")(function* (
  p: Panel,
  staged: string,
  slot: number,
  status: string,
) {
  yield* p.fs.writeFileString(p.path.join(staged, "status.json"), status, { flag: "wx" });
  yield* replace(p, staged, p.path.join(p.folder, String(slot)));
}, Effect.mapError(fileError));

export const startRound = Effect.fn("DemoFiles.startRound")(
  function* (p: Panel, status: string) {
    const { fs, path } = p;
    const history = yield* ignoredFolder(p, path.join(p.root, ".vibeboss/demo-history"));
    const staged = yield* fs.makeTempDirectoryScoped({
      directory: path.dirname(p.folder),
      prefix: ".round-",
    });
    yield* fs.makeDirectory(path.join(staged, "1"));
    yield* fs.writeFileString(path.join(staged, "1/status.json"), status, { flag: "wx" });
    yield* replace(p, staged, p.folder, path.join(history, path.basename(p.folder)));
  },
  Effect.scoped,
  Effect.mapError(fileError),
);
