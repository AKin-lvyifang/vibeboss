// oxlint-disable effecttsgo/node-builtin-import -- stable cross-platform draft filenames.
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { hostPreviewMimeTypeFromExtension } from "@t3tools/shared/filePreview";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as NodeCrypto from "node:crypto";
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

export const directoryExists = Effect.fn("DemoFiles.directoryExists")(function* (
  p: Panel,
  dir: string,
) {
  const info = yield* p.fs.lstat(dir).pipe(
    Effect.catchIf(
      (e) => e.reason._tag === "NotFound",
      () => Effect.succeed(null),
    ),
  );
  // Multi-repository worktrees share only the project's top-level .vibeboss directory.
  if (info?.type === "SymbolicLink" && dir === p.path.join(p.root, ".vibeboss")) {
    const [project] = yield* p.db<{
      workspaceRoot: string;
    }>`SELECT p.workspace_root AS workspaceRoot
      FROM orchestration_v2_projection_threads t JOIN projection_projects p ON p.project_id=t.project_id
      WHERE t.thread_id=${p.threadId} AND p.deleted_at IS NULL`;
    if (
      project &&
      (yield* p.fs.realPath(dir)) ===
        p.path.join(yield* p.fs.realPath(project.workspaceRoot), ".vibeboss")
    )
      return true;
  }
  if (info && info.type !== "Directory") return yield* refuse("Invalid demo folder.");
  return info !== null;
}, Effect.mapError(fileError));

export const preparePanel = Effect.fn("DemoFiles.preparePanel")(function* (p: Panel) {
  yield* directoryExists(p, p.path.join(p.root, ".vibeboss"));
  yield* ignoredFolder(p, p.path.dirname(p.folder));
  yield* p.fs.makeDirectory(p.folder, { recursive: true });
  yield* directoryExists(p, p.folder);
  const versions = p.path.join(p.folder, "versions");
  yield* p.fs.makeDirectory(versions, { recursive: true });
  yield* directoryExists(p, versions);
}, Effect.mapError(fileError));

// A multi-repository checkout can link its top-level .vibeboss to the parent project.
export const outputRoot = Effect.fn("DemoFiles.outputRoot")(function* (p: Panel, cwd: string) {
  const root = yield* p.fs.realPath(cwd);
  const local = p.path.join(root, ".vibeboss");
  yield* p.fs.makeDirectory(local, { recursive: true });
  const base = yield* p.fs.realPath(local);
  if (
    !isWithinRoot(p.path, base, root) &&
    !isWithinRoot(p.path, base, yield* p.fs.realPath(p.root)) &&
    base !== (yield* p.fs.realPath(p.path.join(p.root, ".vibeboss")))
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

export function outputFile(id: string, separator = "/") {
  // IdAllocator uses encodeURIComponent for each part; percent escapes are literal filename characters.
  const filename = separator === "\\" ? id.replaceAll("%", "%25").replaceAll(":", "%3A") : id;
  const stem =
    filename !== "." &&
    filename !== ".." &&
    filename.length <= 250 &&
    /^[a-zA-Z0-9._~%!'():-]+$/.test(filename)
      ? filename
      : NodeCrypto.createHash("sha256").update(id).digest("hex");
  return ".vibeboss/demo-out/" + stem + "/index.html";
}

export const draftPage = Effect.fn("DemoFiles.draftPage")(function* (
  p: Panel,
  cwd: string,
  id: string,
) {
  const output = yield* outputRoot(p, cwd);
  const relative = outputFile(id, p.path.sep);
  const dir = p.path.join(output, p.path.basename(p.path.dirname(relative)));
  if (!(yield* directoryExists(p, dir))) {
    const legacy = dir + ".html";
    if (yield* p.fs.exists(legacy)) {
      if ((yield* p.fs.lstat(legacy)).type !== "File")
        return yield* refuse("Invalid legacy draft.");
      return p.path.dirname(p.path.join(cwd, relative)) + ".html";
    }
    yield* p.fs.makeDirectory(dir, { recursive: true });
  }
  return p.path.join(cwd, relative);
}, Effect.mapError(fileError));

export const stageSubmission = Effect.fn("DemoFiles.stageSubmission")(function* (
  p: Panel,
  source: { cwd: string; draftId: string } | { legacyDirectory: string },
) {
  const { fs, path } = p;
  const dir =
    "legacyDirectory" in source
      ? source.legacyDirectory
      : path.join(
          yield* outputRoot(p, source.cwd),
          path.basename(path.dirname(outputFile(source.draftId, path.sep))),
        );
  const info = yield* fs.lstat(dir).pipe(
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.succeed(null),
    ),
  );
  const directory = yield* fs.makeTempDirectoryScoped({ directory: p.folder, prefix: ".submit-" });
  const staged = path.join(directory, "files");
  yield* fs.makeDirectory(staged);
  const entry = path.join(staged, "index.html");
  if (info === null && "cwd" in source) {
    // Older members only got the single-file path. Never fall back from an invalid new draft.
    const html = yield* readPage(p, dir + ".html");
    yield* fs.writeFileString(entry, html, { flag: "wx" });
    return { directory, html };
  }
  if (info?.type !== "Directory") return yield* refuse("Invalid demo output directory.");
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
  return { directory, html: yield* readPage(p, entry) };
}, Effect.mapError(fileError));

const ENTITIES = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
  ["nbsp", " "],
]);

const decodeEntity = (entity: string, name: string) => {
  const code = /^#x([0-9a-f]+)$/i.exec(name)?.[1] ?? /^#(\d+)$/.exec(name)?.[1];
  if (code === undefined) return ENTITIES.get(name) ?? entity;
  const point = Number.parseInt(code, name[1] === "x" || name[1] === "X" ? 16 : 10);
  return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : entity;
};

export function pageTitle(html: string): string | null {
  // The page's own title sits in its head; inline SVG icons in the body carry titles too.
  const head = html.replace(/<!--[\s\S]*?-->/g, "").split(/<body[\s>]/i)[0] ?? "";
  const raw = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1];
  if (raw === undefined) return null;
  const title = raw
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, decodeEntity)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  return title === "" ? null : title;
}

const resourceTypes = new Map([
  [".css", "text/css"],
  [".js", "text/javascript"],
  [".mjs", "text/javascript"],
  [".json", "application/json"],
]);

export const thumbnailResource = Effect.fn("DemoFiles.thumbnailResource")(
  function* (p: Panel, root: string, relativeUrl: string) {
    const decoded = yield* Effect.try({
      try: () => decodeURIComponent(relativeUrl),
      catch: () => refuse("Invalid Demo resource URL."),
    });
    const parts = decoded.split("/");
    if (parts.some((part) => !part || part.startsWith(".") || /[\\:\0]/.test(part))) return;
    const file = p.path.join(root, ...parts);
    if (!isWithinRoot(p.path, file, root)) return;
    const ext = p.path.extname(file).toLowerCase();
    const contentType = resourceTypes.get(ext) ?? hostPreviewMimeTypeFromExtension(ext);
    if (!contentType) return;
    const info = yield* p.fs.lstat(file);
    if (info.type !== "File" || Number(info.size) > FOLDER_LIMIT) return;
    if (!isWithinRoot(p.path, yield* p.fs.realPath(file), yield* p.fs.realPath(root))) return;
    return { contentType, bytes: yield* p.fs.readFile(file) };
  },
  Effect.orElseSucceed(() => undefined),
);

// Only scan archived source files. External dependencies are never fetched for detection.
export const usesColorScheme = Effect.fn("DemoFiles.usesColorScheme")(
  function* (p: Panel, root: string, html: string) {
    const query = /prefers-color-scheme/i;
    if (query.test(html)) return true;
    const pending = [root];
    while (pending.length) {
      const dir = pending.pop()!;
      for (const name of yield* p.fs.readDirectory(dir)) {
        const file = p.path.join(dir, name);
        const info = yield* p.fs.lstat(file);
        if (info.type === "Directory") pending.push(file);
        else if (
          info.type === "File" &&
          /\.(?:[cm]?js|css)$/i.test(name) &&
          Number(info.size) <= FOLDER_LIMIT &&
          query.test(yield* p.fs.readFileString(file))
        )
          return true;
      }
    }
    return false;
  },
  Effect.orElseSucceed(() => false),
);
