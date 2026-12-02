// VibeBoss: the Today page. To-dos come from the user's Lark chats: the Lark agent runs a fixed
// fetch script with its own identity, then judges the facts in a second, tool-free prompt.
// Goals and principles are plain prose the user or any agent edits; the agent ranks by them.
// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalDateInEffect:off - ids for to-dos; the fetch window and daily run use the machine's local clock and time zone.
import * as NodeCrypto from "node:crypto";

import {
  VibeBossError,
  VibeBossTodayLastRun,
  type VibeBossTodayRun,
  type VibeBossTodayState,
  VibeBossTodayExtractSchedule,
  VibeBossTodayInsightSchedule,
  VibeBossTodayTier,
  VibeBossTodayTodo,
  todayTodoDate,
  type VibeBossTodayUpdateInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../../config.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as LarkAgent from "./LarkAgent.ts";
import * as MacCalendar from "./MacCalendar.ts";
import { syncReminders, toMeetings } from "./TodayMac.ts";
import { LARK_FETCH_SCRIPT } from "./LarkFetchScript.ts";
import {
  cleanTimes,
  type Correction,
  DEFAULT_EXTRACT_SCHEDULE,
  doubaoProviderAdded,
  extractSlot,
  applyTodoDrafts,
  followupCandidates,
  type Draft,
  type Facts,
  gapLabels,
  humanMessages,
  judgePrompt,
  acknowledgeNews,
  localDate,
  localIso,
  parseReply,
  splitExpired,
  windowStart,
} from "./TodayLogic.ts";

const FETCH_TIMEOUT_MS = 8 * 60_000;
const JUDGE_TIMEOUT_MS = 8 * 60_000;
const CORRECTIONS_KEPT = 20;
const DONE_KEPT_DAYS = 30;

const DEFAULT_GOALS = `## 现在的重点


## 长期方向


## 我怎么判断轻重
阻塞别人的事优先，哪怕不大。只抄送我的会和群消息，看纪要就行。团建、接龙这类行政事务不用做。
`;

const Store = Schema.Struct({
  todos: Schema.Array(VibeBossTodayTodo),
  projects: Schema.Array(Schema.String),
  /** Chat name → project, learned when the user moves a to-do. */
  projectRules: Schema.Record(Schema.String, Schema.String),
  corrections: Schema.Array(
    Schema.Struct({ title: Schema.String, chat: Schema.String, tier: VibeBossTodayTier }),
  ),
  lastRun: Schema.NullOr(VibeBossTodayLastRun),
  lastSuccessAt: Schema.NullOr(Schema.String),
  goalsUpdatedAt: Schema.NullOr(Schema.String),
  goalsUpdatedBy: Schema.NullOr(Schema.String),
  /** Meeting title → tier the user picked; recurring meetings keep it. */
  meetingTiers: Schema.optional(Schema.Record(Schema.String, VibeBossTodayTier)),
  /** Reminder id → its title and deadline as last read from the Mac. */
  reminderSeen: Schema.optional(
    Schema.Record(
      Schema.String,
      Schema.Struct({ title: Schema.String, due: Schema.NullOr(Schema.String) }),
    ),
  ),
  extractSchedule: Schema.optional(VibeBossTodayExtractSchedule),
  insightSchedule: Schema.optional(VibeBossTodayInsightSchedule),
  /** The last insight run, so a failed scheduled run is not retried every round. */
  insightTriedAt: Schema.optional(Schema.String),
  insightError: Schema.optional(Schema.NullOr(Schema.String)),
});
type Store = typeof Store.Type;
const decodeStore = Schema.decodeUnknownOption(Schema.fromJsonString(Store));
const Archive = Schema.Array(VibeBossTodayTodo);
const decodeArchive = Schema.decodeUnknownOption(Schema.fromJsonString(Archive));
const encodeArchive = Schema.encodeSync(Schema.fromJsonString(Archive));
const encodeStore = Schema.encodeSync(Schema.fromJsonString(Store));
const isVibeBossError = Schema.is(VibeBossError);
const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

const EMPTY: Store = {
  todos: [],
  projects: [],
  projectRules: {},
  corrections: [],
  lastRun: null,
  lastSuccessAt: null,
  goalsUpdatedAt: null,
  goalsUpdatedBy: null,
};

const fail = (detail: string) => (cause: unknown) => new VibeBossError({ detail, cause });

export const files = Effect.gen(function* () {
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  const dir = path.join(stateDir, "vibeboss", "today");
  return {
    dir,
    store: path.join(dir, "today.json"),
    goals: path.join(dir, "goals.md"),
    archive: path.join(dir, "archive.json"),
    work: path.join(dir, "work"),
    insights: path.join(dir, "insights"),
    insightWork: path.join(dir, "insight-work"),
  };
});

export const readText = Effect.fn("Today.readText")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false)))) return null;
  return yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => null));
});

export const writeText = Effect.fn("Today.writeText")(function* (file: string, text: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs
    .makeDirectory(path.dirname(file), { recursive: true })
    .pipe(Effect.andThen(fs.writeFileString(file, text)), Effect.mapError(fail("保存待办失败")));
});

export const readStore = Effect.fn("Today.readStore")(function* () {
  const raw = yield* readText((yield* files).store);
  if (raw === null) return EMPTY;
  const decoded = decodeStore(raw);
  return decoded._tag === "Some" ? decoded.value : EMPTY;
});

const readArchive = Effect.fn("Today.readArchive")(function* () {
  const raw = yield* readText((yield* files).archive);
  if (raw === null) return [];
  const decoded = decodeArchive(raw);
  return decoded._tag === "Some" ? decoded.value : [];
});

const replaceJson = Effect.fn("Today.replaceJson")(function* (file: string, text: string) {
  const fs = yield* FileSystem.FileSystem;
  const temporary = `${file}.${NodeCrypto.randomUUID()}.tmp`;
  yield* writeText(temporary, text).pipe(
    Effect.andThen(fs.rename(temporary, file).pipe(Effect.mapError(fail("保存待办失败")))),
    Effect.ensuring(fs.remove(temporary, { force: true }).pipe(Effect.ignore)),
  );
});

/** Done to-dos past DONE_KEPT_DAYS move to the archive, written first so none are lost. */
const writeStore = Effect.fn("Today.writeStore")(function* (store: Store) {
  const { live, expired } = splitExpired(store.todos, Date.now() - DONE_KEPT_DAYS * 86_400_000);
  if (expired.length > 0) {
    const ids = new Set(expired.map((todo) => todo.id));
    const kept = (yield* readArchive()).filter((todo) => !ids.has(todo.id));
    yield* replaceJson((yield* files).archive, `${encodeArchive([...kept, ...expired])}\n`);
  }
  yield* replaceJson((yield* files).store, `${encodeStore({ ...store, todos: live })}\n`);
});

const storeLock = Semaphore.makeUnsafe(1);
export const modifyStore = Effect.fn("Today.modifyStore")(function* (
  change: (store: Store) => Store,
) {
  const store = yield* readStore();
  const next = change(store);
  if (next !== store) yield* writeStore(next);
}, storeLock.withPermits(1));

/** Archived to-dos whose day falls in [from, to). Read-only: update only finds live to-dos. */
export const archived = Effect.fn("Today.archived")(function* (from: string, to: string) {
  const todos = (yield* readArchive()).filter((todo) => {
    const date = todayTodoDate(todo);
    return date >= from && date < to;
  });
  return { todos };
});

const readGoals = Effect.fn("Today.readGoals")(function* () {
  return (yield* readText((yield* files).goals)) ?? DEFAULT_GOALS;
});

const nowIso = () => new Date().toISOString();

let running: VibeBossTodayRun | null = null;

const REMINDER_SYNC_MS = 30_000;
let reminderSyncedAt = 0;
let remindersStatus: "ok" | "denied" | "unavailable" = "unavailable";

/** Pulls the Mac's reminders into the to-do list, at most every 30 seconds. */
const syncMacReminders = Effect.fn("Today.syncMacReminders")(function* () {
  // Until access is allowed, check on every read so the page notices the switch right away.
  if (remindersStatus === "ok" && Date.now() - reminderSyncedAt < REMINDER_SYNC_MS) return;
  reminderSyncedAt = Date.now();
  const result = yield* Effect.promise(() => MacCalendar.reminders());
  remindersStatus = result.status;
  if (result.status !== "ok") return;
  yield* modifyStore((store) => {
    const synced = syncReminders({
      todos: store.todos,
      reminders: result.value,
      seen: store.reminderSeen ?? {},
      now: nowIso(),
      newId: () => NodeCrypto.randomUUID(),
    });
    if (
      !synced.changed &&
      Object.keys(synced.seen).length === Object.keys(store.reminderSeen ?? {}).length
    )
      return store;
    const projects = [...store.projects];
    for (const todo of synced.todos)
      if (!projects.includes(todo.project)) projects.push(todo.project);
    return { ...store, todos: synced.todos, projects, reminderSeen: synced.seen };
  });
});

export const meetings = Effect.fn("Today.meetings")(function* (from: string, to: string) {
  const [result, connected] = yield* Effect.promise(() =>
    Promise.all([MacCalendar.events(from, to), MacCalendar.connected()]),
  );
  if (result.status !== "ok") return { status: result.status, connected, meetings: [] };
  const store = yield* readStore();
  return {
    status: "ok" as const,
    connected,
    meetings: toMeetings(result.value, store.meetingTiers ?? {}),
  };
});

export const setMeetingTier = Effect.fn("Today.setMeetingTier")(function* (
  title: string,
  tier: VibeBossTodayTier,
) {
  yield* modifyStore((store) => ({
    ...store,
    meetingTiers: { ...store.meetingTiers, [title]: tier },
  }));
  return {};
});

export const providerAdded = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  return yield* settings.getSettings.pipe(
    Effect.map((current) => doubaoProviderAdded(current.providerInstances)),
    Effect.orElseSucceed(() => false),
  );
});

export const getState = Effect.fn("Today.getState")(function* () {
  yield* syncMacReminders();
  const store = yield* readStore();
  const signedIn = yield* Effect.promise(() => LarkAgent.signedIn());
  return {
    todos: store.todos,
    projects: store.projects,
    goals: yield* readGoals(),
    goalsUpdatedAt: store.goalsUpdatedAt,
    goalsUpdatedBy: store.goalsUpdatedBy,
    running,
    lastRun: store.lastRun,
    schedule: store.extractSchedule ?? DEFAULT_EXTRACT_SCHEDULE,
    agent: { added: yield* providerAdded, installed: LarkAgent.installed(), signedIn },
    reminders: remindersStatus,
  } satisfies VibeBossTodayState;
});

export const update = Effect.fn("Today.update")(function* (input: VibeBossTodayUpdateInput) {
  yield* Effect.gen(function* () {
    const store = yield* readStore();
    const todo = store.todos.find((item) => item.id === input.id);
    if (todo === undefined) return yield* new VibeBossError({ detail: "这条待办已经不在了" });
    const { patch } = input;
    if (patch.done !== undefined && todo.reminderId !== undefined) {
      const result = yield* Effect.promise(() =>
        MacCalendar.completeReminder(todo.reminderId ?? "", patch.done === true),
      );
      if (result.status !== "ok") {
        return yield* new VibeBossError({ detail: "没能在提醒事项里改这一条" });
      }
    }
    const project = patch.project?.trim();
    const next: VibeBossTodayTodo = {
      ...todo,
      newsAt: acknowledgeNews(todo, patch),
      ...(patch.title === undefined ? {} : { title: patch.title.trim() || todo.title }),
      ...(project ? { project } : {}),
      ...(patch.tier === undefined ? {} : { tier: patch.tier }),
      ...(patch.due === undefined ? {} : { due: patch.due }),
      ...(patch.people === undefined
        ? {}
        : { people: [...new Set(patch.people.map((name) => name.trim()).filter(Boolean))] }),
      ...(patch.done === undefined
        ? {}
        : patch.done
          ? { done: true, doneAt: nowIso() }
          : { done: false, doneAt: undefined }),
    };
    const learnsProject = project !== undefined && project !== todo.project && todo.chat !== "";
    const correction: Correction | null =
      patch.tier !== undefined && patch.tier !== todo.tier
        ? { title: todo.title, chat: todo.chat, tier: patch.tier }
        : null;
    yield* writeStore({
      ...store,
      todos: store.todos.map((item) => (item.id === todo.id ? next : item)),
      projects:
        project && !store.projects.includes(project)
          ? [...store.projects, project]
          : store.projects,
      projectRules: learnsProject
        ? { ...store.projectRules, [todo.chat]: project }
        : store.projectRules,
      corrections:
        correction === null
          ? store.corrections
          : [correction, ...store.corrections.filter((item) => item.title !== todo.title)].slice(
              0,
              CORRECTIONS_KEPT,
            ),
    });
  }).pipe(storeLock.withPermits(1));
  return yield* getState();
});

/** Saves the goals text; `by` is "user" or the agent's conversation title. */
export const saveGoals = Effect.fn("Today.saveGoals")(function* (goals: string, by: string) {
  yield* writeText((yield* files).goals, goals.endsWith("\n") ? goals : `${goals}\n`);
  yield* modifyStore((store) => ({ ...store, goalsUpdatedAt: nowIso(), goalsUpdatedBy: by }));
  return yield* getState();
});

export const goalsText = readGoals;

/** Has the Lark agent run the fixed fetch script in `dir` for [start, end) and reads its facts. */
export const fetchFacts = Effect.fn("Today.fetchFacts")(function* (
  dir: string,
  start: string,
  end: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const script = path.join(dir, "fetch.py");
  const factsFile = path.join(dir, "facts.json");
  yield* writeText(script, LARK_FETCH_SCRIPT);
  yield* fs.remove(factsFile).pipe(Effect.ignore);

  const fetch = yield* Effect.promise(() =>
    LarkAgent.run(
      [
        "-C",
        dir,
        "-p",
        `在当前目录运行这条命令，不要做任何别的事，运行完只回复它输出的最后一行：python3 fetch.py '${start}' '${end}'`,
        "--output-format",
        "json",
      ],
      { timeoutMs: FETCH_TIMEOUT_MS, cwd: dir },
    ),
  );
  const rawFacts = yield* readText(factsFile);
  if (rawFacts === null) {
    const why = fetch.timedOut
      ? "读取飞书超时"
      : LarkAgent.replyText(fetch.stdout) || "Doubao Work 没有运行取数脚本";
    return yield* new VibeBossError({ detail: why.slice(0, 200) });
  }
  return (yield* decodeJson(rawFacts).pipe(
    Effect.mapError(fail("取到的飞书消息格式不对")),
  )) as Facts;
});

const runExtraction = Effect.fn("Today.runExtraction")(function* () {
  const paths = yield* files;
  const store = yield* readStore().pipe(storeLock.withPermits(1));
  const now = new Date();
  const facts = yield* fetchFacts(
    paths.work,
    localIso(windowStart(now, store.lastSuccessAt)),
    localIso(now),
  );
  const gaps = gapLabels(facts);
  const humans = humanMessages(facts);

  const candidates = followupCandidates(store.todos, now.getTime());
  let drafts: readonly Draft[] = [];
  if (humans.length > 0) {
    running = { phase: "judging", startedAt: running?.startedAt ?? nowIso() };
    const prompt = judgePrompt({
      facts,
      candidates,
      goals: yield* readGoals(),
      projects: store.projects,
      projectRules: store.projectRules,
      corrections: store.corrections,
      today: localDate(now),
    });
    const judged = yield* Effect.promise(() =>
      LarkAgent.run(["-C", paths.work, "-p", "-", "--output-format", "json"], {
        timeoutMs: JUDGE_TIMEOUT_MS,
        input: prompt,
        cwd: paths.work,
      }),
    );
    const parsed = parseReply(LarkAgent.replyText(judged.stdout));
    if (parsed === null) {
      return yield* new VibeBossError({
        detail: judged.timedOut ? "整理待办超时" : "Doubao Work 的回复里没有待办清单",
      });
    }
    drafts = parsed;
  }
  yield* modifyStore((latest) => {
    const result = applyTodoDrafts({
      drafts,
      facts,
      candidates,
      todos: latest.todos,
      projectRules: latest.projectRules,
      now: nowIso(),
      newId: () => NodeCrypto.randomUUID(),
    });
    const projects = [
      ...new Set([
        ...latest.projects,
        ...result.todos.slice(0, result.added).map((todo) => todo.project),
      ]),
    ];
    return {
      ...latest,
      todos: result.todos,
      projects,
      lastRun: {
        at: nowIso(),
        added: result.added,
        updated: result.updated,
        messages: humans.length,
        gaps,
        error: null,
      },
      lastSuccessAt: now.toISOString(),
    };
  });
});

/** Starts an extraction in the background; fails when one is running or the agent is signed out. */
export const startExtract = Effect.fn("Today.startExtract")(function* () {
  if (running !== null) return yield* getState();
  if (!(yield* providerAdded)) {
    return yield* new VibeBossError({ detail: "先在「智能体提供方」里添加 Doubao Work" });
  }
  if (!LarkAgent.installed()) {
    return yield* new VibeBossError({ detail: "这台电脑没有安装 Doubao Work" });
  }
  if (!(yield* Effect.promise(() => LarkAgent.signedIn(true)))) {
    return yield* new VibeBossError({ detail: "Doubao Work 未登录" });
  }
  if (running !== null) return yield* getState();
  running = { phase: "fetching", startedAt: nowIso() };
  const context = yield* Effect.context<
    FileSystem.FileSystem | Path.Path | ServerConfig.ServerConfig
  >();
  yield* runExtraction().pipe(
    Effect.catchCause((cause) =>
      Effect.gen(function* () {
        const reason = cause.reasons.find((item) => item._tag === "Fail");
        const detail =
          reason !== undefined && reason._tag === "Fail" && isVibeBossError(reason.error)
            ? reason.error.detail
            : "提取失败";
        yield* modifyStore((store) => ({
          ...store,
          lastRun: { at: nowIso(), added: 0, messages: 0, gaps: [], error: detail },
        }));
        yield* Effect.logWarning("today extraction failed", { cause });
      }).pipe(Effect.ignore),
    ),
    Effect.ensuring(Effect.sync(() => (running = null))),
    Effect.provideContext(context),
    Effect.forkDetach,
  );
  return yield* getState();
});

export const setExtractSchedule = Effect.fn("Today.setExtractSchedule")(function* (
  schedule: VibeBossTodayExtractSchedule,
) {
  const times = cleanTimes(schedule.times);
  if (times === null) return yield* new VibeBossError({ detail: "至少留一个时间" });
  yield* modifyStore((store) => ({ ...store, extractSchedule: { ...schedule, times } }));
  return yield* getState();
});

/**
 * Whether a scheduled run is due: the user has opened Today before, the agent is signed in, and
 * nothing ran since the latest scheduled time that has passed today.
 */
export const extractDue = Effect.fn("Today.extractDue")(function* () {
  if (running !== null || !LarkAgent.installed() || !(yield* providerAdded)) return false;
  const raw = yield* readText((yield* files).store);
  if (raw === null) return false;
  const store = yield* readStore();
  const runAt = extractSlot(store.extractSchedule ?? DEFAULT_EXTRACT_SCHEDULE, new Date());
  if (runAt === null) return false;
  const last = store.lastRun === null ? 0 : Date.parse(store.lastRun.at);
  if (last >= runAt.getTime()) return false;
  return yield* Effect.promise(() => LarkAgent.signedIn(true));
});

/** Marks Today as in use, so the daily run starts. */
export const touch = Effect.fn("Today.touch")(function* () {
  yield* Effect.gen(function* () {
    if ((yield* readText((yield* files).store)) === null) yield* writeStore(EMPTY);
  }).pipe(storeLock.withPermits(1));
});

/** Opens the System Settings pane, then checks again on the next read. */
export const openPrivacy = Effect.fn("Today.openPrivacy")(function* (
  pane: "calendars" | "reminders" | "accounts",
) {
  yield* Effect.promise(() => MacCalendar.openPrivacy(pane));
  reminderSyncedAt = 0;
  return {};
});
