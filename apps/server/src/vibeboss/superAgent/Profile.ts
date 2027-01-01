import * as History from "../PersonalMemoryHistory.ts";
import type { EnvironmentId, RunId, NodeId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  SuperAgentChapter,
  SuperAgentCitation,
  SuperAgentError,
  SuperAgentProfileChange,
  type SuperAgentState,
  type SuperAgentSetup,
  type SuperAgentPassage,
  type SuperAgentProfile,
} from "@t3tools/contracts/vibebossSuperAgent";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as Config from "../../config.ts";
import * as Personal from "../PersonalMemory.ts";
import { folderOf, readOptional, hashOf } from "../ProjectMemory.ts";
import { agentContent, type AgentWrite } from "../ProjectMemoryWrite.ts";
import { atomic, configVersion } from "../RulesVersions.ts";
import type { Store } from "../taskCards/TaskCardStore.ts";
import * as Rules from "../VibeBoss.ts";
import { isSuperAgent } from "./Identity.ts";
import { RunId as Run, NodeId as Node } from "@t3tools/contracts/baseSchemas";

export const error = (code: SuperAgentError["code"], detail: string) =>
  new SuperAgentError({ code, detail });
const isFailure = Schema.is(SuperAgentError);
export const failed = (e: unknown) =>
  isFailure(e) ? e : error("failed", e instanceof Error ? e.message : "读取或保存记忆失败。");
const conflict = () => error("conflict", "这段记忆已更新，请刷新后再试。");
export const notHost = () => error("not_host", "主电脑不在线。");
const titles = { about: "个人记忆", manner: "我怎么做事", story: "一起做过的事" };
const files = { manner: "current.md", story: "decisions.md" };
const Position = Schema.Struct({ runId: Run, nodeId: Node });
type Position = { runId: RunId; nodeId: NodeId };
const Change = Schema.Struct({
  ...SuperAgentProfileChange.fields,
  position: Schema.optionalKey(Position),
  revision: Schema.Number,
  offset: Schema.Number,
  beforeRaw: Schema.String,
  afterRaw: Schema.String,
});
type Change = typeof Change.Type;
export const ProfileLog = Schema.Struct({
  changes: Schema.Array(Change),
  citations: Schema.Record(
    Schema.String,
    Schema.Struct({ ...SuperAgentCitation.fields, cardTitle: Schema.optionalKey(Schema.String) }),
  ),
});
const Journal = Schema.fromJsonString(ProfileLog);
const decode = Schema.decodeEffect(Journal);
const encode = Schema.encodeSync(Journal);
type Journal = typeof Journal.Type;
export type Remembered = Pick<
  Change,
  "id" | "undone" | "revision" | "after" | "before" | "position"
>;
type Deps = {
  root: string;
  environmentId: EnvironmentId;
  state: Effect.Effect<SuperAgentState, SuperAgentError>;
  providers: Effect.Effect<readonly ServerProvider[], SuperAgentError>;
  store: Store;
  remember: (change: Remembered) => Effect.Effect<void, SuperAgentError>;
};
const now = DateTime.now.pipe(Effect.map(DateTime.formatIso));
const short = (s: string) => hashOf(s).slice(0, 20);
const mark = /^(?:#+|[-*+]|\d+[.)])[ \t]+/u;
const paragraph =
  /#+[ \t][^\n]*|\S[^\n]*(?:\r?\n(?![ \t]*(?:\r?\n|(?:#+|[-*+]|\d+[.)])[ \t]))[^\n]+)*/gu;
// A story entry stays whole: its card number and its text belong together.
const patterns: Record<SuperAgentChapter, RegExp> = {
  manner: paragraph,
  about: /[^\r\n]+/gu,
  story: /\S[^\n]*(?:\r?\n(?![ \t]*\r?\n)[^\n]+)*/gu,
};
/** What changed, in words: no headings unless there is nothing else, no list marks. */
function inWords(raw: string) {
  const lines = raw.split("\n").flatMap((line) => line.trim() || []);
  const said = lines.filter((line) => !line.startsWith("#"));
  return (said.length ? said : lines).map((line) => line.replace(mark, "")).join("\n");
}
/** The passages with the headings between them, which hold text but are not passages. */
function segments(chapter: SuperAgentChapter, body: string) {
  const counts = new Map<string, number>();
  let group: string | undefined;
  return Array.from(body.matchAll(patterns[chapter])).flatMap((match) => {
    const full = match[0].trim();
    if (!full) return [];
    const heading = /^#+\s+([^\n]+)$/u.exec(full)?.[1]?.trim();
    if (heading) {
      group = heading;
      const start = match.index + match[0].indexOf(full);
      return [{ text: full, id: "", start, offset: start, heading: true }];
    }
    const text = full.replace(chapter === "about" ? /^[-*]\s+/u : mark, "");
    const count = counts.get(text) ?? 0;
    counts.set(text, count + 1);
    const start = match.index + match[0].indexOf(full);
    return [
      {
        text,
        id: short(chapter + "\n" + count + "\n" + text),
        start,
        offset: start + full.length - text.length,
        heading: false,
        ...(group ? { group } : {}),
      },
    ];
  });
}
export const passages = (chapter: SuperAgentChapter, body: string) =>
  segments(chapter, body).filter((s) => !s.heading);
// Retain the smallest changed group of lines or entries, not an entire chapter snapshot.
function difference(before: string, after: string, chapter: SuperAgentChapter) {
  const split = chapter === "story" ? /(?<=\n\n)/u : /(?<=\n)/u;
  const a = before.split(split),
    b = after.split(split);
  let start = 0;
  while (start < a.length && a[start] === b[start]) start++;
  while (a.length > start && b.length > start && a.at(-1) === b.at(-1)) {
    a.pop();
    b.pop();
  }
  return {
    offset: a.slice(0, start).join("").length,
    beforeRaw: a.slice(start).join(""),
    afterRaw: b.slice(start).join(""),
  };
}
function locate(change: Change, body: string) {
  if (!change.undoable) return -1;
  const raw = change.undone ? change.beforeRaw : change.afterRaw;
  const start = change.offset;
  if (start > body.length || !body.startsWith(raw, start)) return -1;
  if (!raw) return start;
  const text = raw.trim();
  const end = start + raw.length;
  // Never undo a substring of a passage that was later extended outside this page.
  const entries = segments(change.chapter, body);
  const from = start + raw.indexOf(text);
  return (entries.some((p) => p.start === from || p.offset === from) &&
    entries.some((p) => p.offset + p.text.length === from + text.length)) ||
    (change.position &&
      (!start || body[start - 1] === "\n") &&
      (end === body.length || body[end] === "\n" || raw.endsWith("\n")))
    ? start
    : -1;
}

function trackEdit(old: Change, edit: Change): Change {
  if (!old.undoable || old.chapter !== edit.chapter) return old;
  const removed = edit.undone ? edit.afterRaw : edit.beforeRaw;
  const added = edit.undone ? edit.beforeRaw : edit.afterRaw;
  const end = old.offset + (old.undone ? old.beforeRaw : old.afterRaw).length;
  if (edit.offset >= end) return old;
  if (edit.offset + removed.length <= old.offset)
    return { ...old, offset: old.offset + added.length - removed.length };
  return { ...old, undoable: false };
}

export const make = Effect.fn("SuperAgent.Profile")(function* (deps: Deps) {
  const env = yield* Effect.context<FileSystem.FileSystem | Path.Path | Config.ServerConfig>();
  const fs = yield* FileSystem.FileSystem,
    path = yield* Path.Path,
    sql = yield* SqlClient.SqlClient;
  const folder = yield* folderOf(deps.root);
  const file = path.join(path.dirname(deps.root), "super-agent-profile.json");
  const lock = (yield* Semaphore.make(1)).withPermits(1);
  const run = <A, E>(
    effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Config.ServerConfig>,
  ) => lock(effect.pipe(Effect.provide(env), Effect.mapError(failed)));
  const journal = Effect.gen(function* () {
    if (!(yield* fs.exists(file))) return { changes: [], citations: {} } satisfies Journal;
    return yield* decode(yield* fs.readFileString(file));
  });
  const load = Effect.gen(function* () {
    const state = yield* deps.state;
    if (!state.host || state.host.environmentId !== deps.environmentId || !isSuperAgent(state))
      return yield* notHost();
    const config = yield* Rules.readConfig();
    const manner = yield* readOptional(folder, files.manner),
      story = yield* readOptional(folder, files.story);
    const bodies = { manner: manner ?? "", story: story ?? "", about: config.sharedRules ?? "" };
    const log: Journal = yield* journal;
    const revision = hashOf(
      [...Object.values(bodies), log.changes[0]?.id, ...log.changes.map((c) => c.revision)].join(
        "\0",
      ),
    );
    return {
      bodies,
      exists: { manner: manner !== null, story: story !== null },
      config,
      log,
      revision,
      state,
      host: state.host,
    };
  });
  type Data = Effect.Success<typeof load>;
  const present = Effect.fn("SuperAgent.profile")(function* (data: Data) {
    const { bodies, log, revision, state, host } = data;
    const at = yield* now;
    const citations = { ...log.citations };
    const chapters: Record<SuperAgentChapter, SuperAgentPassage[]> = {
      manner: [],
      about: [],
      story: [],
    };
    let dirty = false;
    const personalHistory = yield* Effect.cached(
      Effect.flatMap(Rules.resolvePaths, (paths) => History.readLog(paths.dir)),
    );
    for (const chapter of SuperAgentChapter.literals) {
      for (const { text, id, group } of passages(chapter, bodies[chapter])) {
        const number =
          chapter === "story" ? /(?:#|卡号[：: ]*|任务卡\s*)(\d+)/u.exec(text)?.[1] : undefined;
        const source = citations[id]?.card;
        const row =
          number && (!source || source.environmentId === deps.environmentId)
            ? (yield* sql<{
                id: string;
              }>`SELECT id FROM vibeboss_task_cards WHERE number=${Number(number)}`)[0]
            : undefined;
        const card = row ? yield* deps.store.get(row.id, true) : undefined;
        const ref = card ? { environmentId: deps.environmentId, id: card.id } : undefined;
        if (!citations[id]) {
          const origin =
            chapter === "about"
              ? (yield* personalHistory).find((entry) =>
                  entry.added.some((line) => line.replace(/^[-*]\s+/u, "") === text),
                )
              : undefined;
          citations[id] = {
            id,
            text,
            at: origin?.at ?? at,
            source: origin?.source || card?.projectTitle || titles[chapter],
            ...(ref ? { card: ref } : {}),
          };
          dirty = true;
        }
        if (card && citations[id]!.cardTitle !== card.title) {
          citations[id] = { ...citations[id]!, cardTitle: card.title };
          dirty = true;
        }
        const stored = citations[id]!;
        const date = stored.at ?? at;
        chapters[chapter].push({
          id,
          text,
          ...(group ? { group } : {}),
          updatedAt: date,
          ...(stored.cardTitle
            ? {
                card: {
                  title: stored.cardTitle,
                  date: date.slice(0, 10),
                  ...(stored.card ? { ref: stored.card } : {}),
                },
              }
            : {}),
        });
      }
    }
    if (dirty) yield* atomic(file, encode({ ...log, citations }));
    const words =
      /常说的词[：:]([^\n]+)/u
        .exec(bodies.about)?.[1]
        ?.split(/[、,，/|；;]+/u)
        .map((w) => w.trim())
        .filter(Boolean) ?? [];
    return {
      revision,
      chapters,
      words,
      level: state.level,
      finishedCards: state.finishedCards ?? 0,
      knownDays: Math.max(
        1,
        1 +
          Math.floor(
            (Date.parse(at) - Date.parse(state.firstOpenedAt ?? host.claimedAt)) / 86400000,
          ),
      ),
    } satisfies SuperAgentProfile;
  });
  const get = run(load.pipe(Effect.flatMap(present)));
  const persist = Effect.fn("SuperAgent.save")(function* (
    data: Data,
    change: Change,
    body: string,
  ) {
    const { chapter } = change;
    if (chapter === "manner" && Array.from(body).length > 4000)
      return yield* error("failed", "我怎么做事最多 4000 字。");
    if (chapter === "about") {
      if (Array.from(body).length > Personal.HARD_LIMIT)
        return yield* error("failed", "个人记忆过长。");
      yield* Personal.saveUserConfig(
        { patch: { sharedRules: body }, expectedVersion: configVersion(data.config) },
        yield* deps.providers,
      );
    } else {
      if (Buffer.byteLength(body) > 65536) return yield* error("failed", "记忆文件超过 64 KB。");
      if (body !== data.bodies[chapter]) yield* atomic(path.join(folder, files[chapter]), body);
    }
    const changes = [
      change,
      ...data.log.changes.filter((c) => c.id !== change.id).map((c) => trackEdit(c, change)),
    ];
    yield* atomic(file, encode({ ...data.log, changes }));
    if (chapter !== "about") yield* deps.store.notify({ agent: true });
    if (change.position) yield* deps.remember(change);
    return yield* present(yield* load);
  });
  const record = Effect.fn("SuperAgent.record")(function* (
    data: Data,
    chapter: SuperAgentChapter,
    body: string,
    diff: ReturnType<typeof difference>,
    position?: Position,
    fixedId?: string,
  ) {
    const at = yield* now;
    const change: Change = {
      id: fixedId ?? short(data.revision + chapter + body + at),
      revision: 1,
      chapter,
      heading: titles[chapter],
      at,
      undone: false,
      undoable: true,
      ...diff,
      before: inWords(diff.beforeRaw),
      after: inWords(diff.afterRaw),
      ...(position ? { position } : {}),
    };
    return yield* persist(data, change, body);
  });
  // Each chapter is a single undoable addition. Retrying must also respect a user's undo.
  const initialize = (notes: SuperAgentSetup["notes"]) =>
    run(
      Effect.gen(function* () {
        const saved = notes.filter((n) => n.chapter === "about");
        for (const chapter of ["manner", "story"] as const) {
          const rows = notes.filter((n) => n.chapter === chapter);
          if (!rows.length) continue;
          const id = "initial-" + chapter;
          const data = yield* load;
          const previous = data.log.changes.find((c) => c.id === id);
          if (previous) {
            if (!previous.undone)
              saved.push(...rows.filter((n) => previous.afterRaw.split("\n\n").includes(n.text)));
            continue;
          }
          const body = data.bodies[chapter];
          const separator = body ? "\n\n" : "";
          // A crash between writing the body and its journal leaves the exact paragraphs on disk.
          const block = rows.map((n) => n.text).join("\n\n");
          const at = ("\n\n" + body + "\n\n").indexOf("\n\n" + block + "\n\n");
          if (at >= 0) {
            const offset = Math.max(0, at - 2);
            yield* record(
              data,
              chapter,
              body,
              { offset, beforeRaw: "", afterRaw: body.slice(offset, at + block.length) },
              undefined,
              id,
            );
            saved.push(...rows);
            continue;
          }
          let addition = "";
          for (const row of rows) {
            const next = addition + (addition ? "\n\n" : separator) + row.text;
            if (chapter === "manner" && Array.from(body + next).length > 4000) continue;
            addition = next;
            saved.push(row);
          }
          if (addition)
            yield* record(
              data,
              chapter,
              body + addition,
              { offset: body.length, beforeRaw: "", afterRaw: addition },
              undefined,
              id,
            );
        }
        return saved;
      }),
    );
  const save = (input: {
    chapter: SuperAgentChapter;
    passageId: string;
    text: string;
    expectedRevision: string;
  }) =>
    run(
      Effect.gen(function* () {
        const data = yield* load;
        if (data.revision !== input.expectedRevision) return yield* conflict();
        const { chapter } = input;
        const body = data.bodies[chapter];
        const p = passages(chapter, body).find((p) => p.id === input.passageId);
        if (!p) return yield* conflict();
        const next = body.slice(0, p.offset) + input.text + body.slice(p.offset + p.text.length);
        if (body === next) return yield* present(data);
        return yield* record(data, chapter, next, {
          beforeRaw: p.text,
          afterRaw: input.text,
          offset: p.offset,
        });
      }),
    );
  const history = run(
    Effect.gen(function* () {
      const { log, bodies } = yield* load;
      return log.changes.map((c) => ({
        id: c.id,
        chapter: c.chapter,
        heading: c.heading,
        before: c.beforeRaw.trim(),
        after: c.afterRaw.trim(),
        at: c.at,
        undone: c.undone,
        undoable: locate(c, bodies[c.chapter]) >= 0,
      }));
    }),
  );
  const undo = (input: { changeId: string; expectedRevision: string; restore?: boolean }) =>
    run(
      Effect.gen(function* () {
        const data = yield* load;
        const c = data.log.changes.find((c) => c.id === input.changeId);
        if (!c || data.revision !== input.expectedRevision || c.undone !== !!input.restore)
          return yield* conflict();
        const body = data.bodies[c.chapter],
          start = locate(c, body);
        if (start < 0) return yield* conflict();
        const [old, next] = c.undone ? [c.beforeRaw, c.afterRaw] : [c.afterRaw, c.beforeRaw];
        return yield* persist(
          data,
          { ...c, offset: start, revision: c.revision + 1, undone: !c.undone },
          body.slice(0, start) + next + body.slice(start + old.length),
        );
      }),
    );
  const write = (input: AgentWrite, position?: Position) =>
    run(
      Effect.gen(function* () {
        const data = yield* load;
        if (input.path !== files.manner && input.path !== files.story)
          return yield* error("failed", "只能写 current.md 或 decisions.md。");
        const chapter = input.path === files.manner ? "manner" : "story";
        const before = data.bodies[chapter];
        const result = agentContent(
          chapter === "story" ? "decisions" : "current",
          "",
          data.exists[chapter] ? before : null,
          data.exists[chapter] ? hashOf(before) : null,
          input,
        );
        if (typeof result === "string") return yield* error("failed", result);
        const body =
          chapter === "story"
            ? before.trimEnd() + (before.trim() ? "\n\n" : "") + input.append!.trim()
            : result.content;
        if (body !== before) {
          const delta = body.startsWith(before)
            ? { offset: before.length, beforeRaw: "", afterRaw: body.slice(before.length) }
            : difference(before, body, chapter);
          yield* record(data, chapter, body, delta, position);
        }
        return { path: input.path, version: hashOf(body) };
      }),
    );
  const citation = (id: string) =>
    run(
      Effect.gen(function* () {
        const { log } = yield* load;
        if (!Object.hasOwn(log.citations, id)) return yield* error("not_found", "未找到这条记忆。");
        return log.citations[id]!;
      }),
    );
  const exportLog = run(
    Effect.gen(function* () {
      const log: Journal = yield* journal;
      return { ...log, changes: log.changes.map(({ position: _, ...change }) => change) };
    }),
  );
  const mergeLog = (incoming: Journal) =>
    run(
      Effect.gen(function* () {
        const local: Journal = yield* journal;
        const merged = new Map(local.changes.map((c) => [c.id, c]));
        for (const c of incoming.changes) {
          const old = merged.get(c.id);
          if (!old || c.revision > old.revision) merged.set(c.id, c);
        }
        const changes = [...merged.values()].sort((a, b) => b.at.localeCompare(a.at));
        yield* atomic(
          file,
          encode({ changes, citations: { ...local.citations, ...incoming.citations } }),
        );
      }),
    );
  return {
    initialize,
    exportLog,
    mergeLog,
    get,
    save,
    undo,
    history,
    citation,
    write,
  };
});
