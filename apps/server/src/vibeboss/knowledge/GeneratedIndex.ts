import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { tokenize } from "../KnowledgeIndex.ts";
import { GENERATED_DIR } from "../KnowledgeNaming.ts";
import { digest, parseGenerated, plainBody } from "./GeneratedFormat.ts";

const sections = { 知识点: "point", 主题: "topic" } as const;
const serialize = Semaphore.makeUnsafe(1).withPermits(1);

export type Candidate = NonNullable<ReturnType<typeof parseGenerated>> & {
  text: string;
  path: string;
  digest: string;
  terms: string;
};

// A replacement directory at the same path must not inherit another collection's history.
export const identifyLibrary = Effect.fn("VibeBossKnowledgeFiles.identifyLibrary")(function* (
  folder: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const root = yield* fs.realPath(folder);
  const info = yield* fs.stat(root);
  return {
    root,
    key: `${info.dev}:${Option.getOrElse(info.ino, () => 0n)}:${root}`,
  };
});

// Only the two designated directories beneath each category contain managed files.
// A symlink must never make another library's contents appear here.
export const scan = Effect.fn("VibeBossKnowledgeFiles.scan")(function* (library: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const candidates = new Map<string, Candidate>();
  const duplicates = new Set<string>();
  const excluded: string[] = [];
  for (const category of yield* fs.readDirectoryEntries(library)) {
    if (
      category.type !== "Directory" ||
      category.name.startsWith(".") ||
      category.name === GENERATED_DIR
    )
      continue;
    for (const [section, kind] of Object.entries(sections)) {
      const prefix = [category.name, GENERATED_DIR, section];
      const directory = path.join(library, ...prefix);
      const real = yield* fs.realPath(directory).pipe(
        Effect.catchIf(
          (error) => error.reason._tag === "NotFound",
          () => Effect.succeed(null),
        ),
      );
      if (real !== directory) continue;
      for (const entry of yield* fs.readDirectoryEntries(directory)) {
        if (entry.type !== "File" || entry.name.startsWith(".") || !/\.md$/i.test(entry.name))
          continue;
        const relative = [...prefix, entry.name].join("/");
        const absolute = path.join(directory, entry.name);
        if ((yield* fs.realPath(absolute)) !== absolute) continue;
        const bytes = yield* fs.readFile(absolute);
        const text = new TextDecoder().decode(bytes);
        const parsed = parseGenerated(text);
        if (!parsed || parsed.header.kind !== kind) {
          excluded.push(relative);
          continue;
        }
        const { header, links } = parsed;
        if (candidates.has(header.id)) {
          duplicates.add(header.id);
          excluded.push(relative);
          continue;
        }
        candidates.set(header.id, {
          path: relative,
          header,
          links,
          body: parsed.body,
          text,
          digest: digest(bytes),
          terms: tokenize(plainBody(parsed.body).normalize("NFKC")),
        });
      }
    }
  }
  for (const id of duplicates) {
    excluded.push(candidates.get(id)!.path);
    candidates.delete(id);
  }
  return { candidates, duplicates, excluded };
});

// A frozen topic keeps its original header, even after a source is withdrawn.
// Resolve surviving references the same way for counts, documents and sync.
export function topicReferences(
  file: Candidate,
  candidates: ReadonlyMap<string, Candidate>,
  visible: (member: Candidate) => boolean,
) {
  const category = file.path.split("/")[0];
  return file.header.sources.flatMap((source) => {
    if (source.kind !== "point") return [];
    const member = candidates.get(source.id);
    if (
      !member ||
      member.path.split("/")[0] !== category ||
      !member.header.sources.some((s) => s.kind === "conversation") ||
      !visible(member)
    )
      return [];
    return [
      { id: source.id, revision: source.revision, title: member.header.title, path: member.path },
    ];
  });
}

// The last *committed* change is the baseline, never a hash from an earlier index scan.
// A pending batch hides all its files until recovery verifies every write.
export const rebuild = Effect.fn("VibeBossKnowledgeFiles.rebuild")(function* (
  folder: string,
  commit?: Effect.Effect<void, SqlError, SqlClient.SqlClient>,
) {
  const sql = yield* SqlClient.SqlClient;
  const { root, key: library } = yield* identifyLibrary(folder);
  const { candidates, duplicates, excluded } = yield* scan(root);
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      // Index rows and the batch status must commit together. A failed insert
      // leaves a pending batch that startup or the next split can resume.
      if (commit) yield* commit;
      const changes = yield* sql<{ entry_id: string; after_digest: string | null; manual: number }>`
      SELECT entry_id,after_digest,manual FROM (
        SELECT c.entry_id,c.after_digest,c.manual,
          ROW_NUMBER() OVER (PARTITION BY c.entry_id ORDER BY u.seq DESC) AS position
        FROM vibeboss_kb_changes c JOIN vibeboss_kb_updates u
          ON c.library=u.library AND c.update_id=u.id
        WHERE c.library=${library} AND u.status='committed'
      ) WHERE position=1`;
      const history = new Map(changes.map((row) => [row.entry_id, row]));
      const pending = yield* sql<{ entry_id: string; path: string }>`
      SELECT c.entry_id,c.path FROM vibeboss_kb_changes c JOIN vibeboss_kb_updates u
        ON c.library=u.library AND c.update_id=u.id
      WHERE c.library=${library} AND u.status='pending'`;
      const hiddenIds = new Set(pending.map((row) => row.entry_id));
      const hiddenPaths = new Set(pending.map((row) => row.path));
      const conflicts = yield* sql<{ entry_id: string; path: string }>`
        SELECT entry_id,path FROM vibeboss_kb_conflicts WHERE library=${library}`;
      const occupied = new Set([...excluded, ...Array.from(candidates.values(), (f) => f.path)]);
      for (const { entry_id: id, path } of conflicts) {
        const file = candidates.get(id);
        const restored = file?.path === path && file.digest === history.get(id)?.after_digest;
        if (restored || (!file && !duplicates.has(id) && !occupied.has(path))) {
          yield* sql`DELETE FROM vibeboss_kb_conflicts WHERE library=${library} AND entry_id=${id}`;
        } else {
          hiddenIds.add(id);
          hiddenPaths.add(path);
        }
      }
      yield* sql`DELETE FROM vibeboss_kb_terms WHERE library=${library}`;
      yield* sql`DELETE FROM vibeboss_kb_topics WHERE library=${library}`;
      yield* sql`DELETE FROM vibeboss_kb_files WHERE library=${library}`;
      yield* sql`DELETE FROM vibeboss_kb_aliases WHERE library=${library}`;
      yield* sql`DELETE FROM vibeboss_kb_links WHERE library=${library}`;
      const visible = (file: Candidate) =>
        !hiddenIds.has(file.header.id) &&
        !hiddenPaths.has(file.path) &&
        history.get(file.header.id)?.after_digest !== null;
      let indexed = 0;
      for (const [id, file] of candidates) {
        const record = history.get(id);
        const manual = !record || record.manual === 1 || record.after_digest !== file.digest;
        const h = file.header;
        if (!visible(file)) {
          excluded.push(file.path);
          continue;
        }
        const topic = h.topic ?? (h.kind === "topic" ? h.title : undefined);
        // Keep the file indexed for editing and recovery even when the last
        // member is gone. Only the active topic disappears from the overview.
        const refs = h.kind === "topic" ? topicReferences(file, candidates, visible) : null;
        if (topic && (!refs || (refs.length && (manual || refs.length === h.sources.length))))
          yield* sql`INSERT INTO vibeboss_kb_topics(library,entry_id,topic) VALUES(${library},${id},${topic})`;
        yield* sql`INSERT INTO vibeboss_kb_files (library,entry_id,path,kind,title,type,scope,revision,digest,protected)
        VALUES (${library},${id},${file.path},${h.kind},${h.title},${h.type},${h.scope},${h.revision},${file.digest},${manual ? 1 : 0})`;
        yield* sql`INSERT INTO vibeboss_kb_terms(library,entry_id,terms) VALUES(${library},${id},${file.terms})`;
        const names = new Set(
          [h.title, ...h.aliases].map((name) => name.normalize("NFKC").trim().toLowerCase()),
        );
        for (const name of names) {
          yield* sql`INSERT INTO vibeboss_kb_aliases (library,entry_id,alias) VALUES (${library},${id},${name})`;
        }
        for (const link of file.links) {
          yield* sql`INSERT INTO vibeboss_kb_links (library,entry_id,relation,target_id)
          VALUES (${library},${id},${link.relation},${link.targetId})`;
        }
        indexed++;
      }
      return { library, indexed, excluded };
    }),
  );
}, serialize);

// A batch must check the version it prepared against again before replacing the file.
// A missing index, an unexpected move or a failed read is never permission to write.
export const canReplace = Effect.fn("VibeBossKnowledgeFiles.canReplace")(
  function* (
    folder: string,
    id: string,
    expected: { readonly path: string; readonly digest: string },
  ) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const sql = yield* SqlClient.SqlClient;
    const { root, key: library } = yield* identifyLibrary(folder);
    const [row] = yield* sql`SELECT 1 FROM vibeboss_kb_files
    WHERE library=${library} AND entry_id=${id} AND path=${expected.path}
      AND digest=${expected.digest} AND protected=0`;
    if (!row) return false;
    // A copy can introduce a duplicate after the last index refresh.
    const live = (yield* scan(root)).candidates.get(id);
    if (!live || live.path !== expected.path || live.digest !== expected.digest) return false;
    const parts = expected.path.split("/");
    if (
      parts.length !== 4 ||
      parts[1] !== GENERATED_DIR ||
      !Object.hasOwn(sections, parts[2]!) ||
      parts.some((part) => !part || part === "." || part === ".." || /[\\:]/.test(part))
    )
      return false;
    const absolute = path.join(root, ...parts);
    if ((yield* fs.realPath(absolute)) !== absolute) return false;
    return digest(yield* fs.readFile(absolute)) === expected.digest;
  },
  Effect.orElseSucceed(() => false),
);
