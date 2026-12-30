// VibeBoss: the Today page. To-dos come from the user's Lark chats: the Lark agent runs a fixed
// fetch script with its own identity, then judges the facts in a second, tool-free prompt.
// Goals and principles are plain prose the user or any agent edits; the agent ranks by them.
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-date-in-effect -- ids for to-dos; the fetch window and daily run use the machine's local clock and time zone.
import * as NodeCrypto from "node:crypto";

import { VibeBossError } from "@t3tools/contracts/vibeboss";
import {
  VibeBossTodayExtractSchedule,
  VibeBossTodayInsightSchedule,
  VibeBossTodayLastRun,
  VibeBossTodayModel,
  VibeBossTodayModelFallback,
  VibeBossTodayTier,
  VibeBossTodayTodo,
  todayTodoDate,
  type VibeBossTodayNotificationChannel,
  type VibeBossTodayRun,
  type VibeBossTodaySnooze,
  type VibeBossTodayState,
  type VibeBossTodayUpdateInput,
} from "@t3tools/contracts/vibebossToday";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../../config.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as LarkAgent from "./LarkAgent.ts";
import * as MacCalendar from "./MacCalendar.ts";
import {
  NOTIFICATION_INTERVAL_MS,
  attentionView,
  cachedAttentionView,
  snoozeUntil,
  type SnoozeResolutions,
} from "./TodayAttention.ts";
import { fingerprint, validPosition, validWindow } from "./TodayCheckpoint.ts";
import * as Doubao from "./TodayDoubao.ts";
import { applyExternal, judgeExternal, type ReadMerged } from "./TodayEvidence.ts";
import * as Groups from "./TodayGroups.ts";
import {
  DEFAULT_EXTRACT_SCHEDULE,
  Facts,
  LegacyFacts,
  acknowledgeNews,
  applyTodoDrafts,
  cleanTimes,
  doubaoProvider,
  extractSlot,
  followupCandidates,
  gapLabels,
  humanMessages,
  judgePrompt,
  localDate,
  localIso,
  parseReply,
  splitExpired,
  windowStart,
  type Correction,
  type FactMessage,
} from "./TodayLogic.ts";
import { changedReminderIds, syncReminders, toMeetings } from "./TodayMac.ts";
import { restoreDrafts } from "./TodayMessageIds.ts";
import * as TodayMessages from "./TodayMessages.ts";
import { shelveQuietTodos } from "./TodayShelving.ts";

const CORRECTIONS_KEPT = 20;
const DONE_KEPT_DAYS = 30;

const DEFAULT_GOALS = `## 现在的重点


## 长期方向


## 我怎么判断轻重
阻塞别人的事优先，哪怕不大。只抄送我的会和群消息，看纪要就行。团建、接龙这类行政事务不用做。
`;

const ExtractionAnchor = Schema.Struct({
  start: Schema.String,
  end: Schema.String,
  snapshotId: Schema.String,
});
const Extraction = Schema.Struct({
  ...ExtractionAnchor.fields,
  goals: Schema.optional(Schema.String),
  excludedChatIds: Schema.optional(Schema.Array(Schema.String)),
  next: Schema.Number,
  step: Schema.Number,
  added: Schema.Number,
  updated: Schema.Number,
  autoDoneIds: Schema.optional(Schema.Array(Schema.String)),
  autoDone: Schema.optional(Schema.Number),
  shelved: Schema.optional(Schema.Number),
  gaps: Schema.Array(Schema.String),
  proof: Schema.String,
});
type Extraction = typeof Extraction.Type;

function sealExtraction(progress: Omit<Extraction, "proof">): Extraction {
  const { start, end, snapshotId, next, step, added, updated, gaps } = progress;
  const parts: unknown[] = [snapshotId, start, end, next, step, added, updated, gaps];
  if (progress.goals !== undefined || progress.excludedChatIds !== undefined)
    parts.push(progress.goals, progress.excludedChatIds);
  if (
    progress.autoDone !== undefined ||
    progress.shelved !== undefined ||
    progress.autoDoneIds !== undefined
  )
    parts.push(progress.autoDone, progress.shelved, progress.autoDoneIds);
  return { ...progress, proof: fingerprint(...parts) };
}

function restartExtraction(
  anchor: typeof ExtractionAnchor.Type,
  gaps: readonly string[],
  scope?: Pick<Extraction, "goals" | "excludedChatIds">,
): Extraction {
  return sealExtraction({
    ...scope,
    start: anchor.start,
    end: anchor.end,
    snapshotId: anchor.snapshotId,
    next: 0,
    step: 0,
    added: 0,
    updated: 0,
    autoDone: 0,
    autoDoneIds: [],
    shelved: 0,
    gaps,
  });
}

const Store = Schema.Struct({
  storeVersion: Schema.Int.pipe(Schema.withDecodingDefaultKey(Effect.succeed(0))),
  todos: Schema.Array(VibeBossTodayTodo),
  projects: Schema.Array(Schema.String),
  /** Chat name → project, learned when the user moves a to-do. */
  projectRules: Schema.Record(Schema.String, Schema.String),
  corrections: Schema.Array(
    Schema.Struct({ title: Schema.String, chat: Schema.String, tier: VibeBossTodayTier }),
  ),
  lastRun: Schema.NullOr(VibeBossTodayLastRun),
  lastSuccessAt: Schema.NullOr(Schema.String),
  lastNotificationAt: Schema.optional(Schema.String),
  lastHudNotificationAt: Schema.optional(Schema.String),
  extraction: Schema.optional(Extraction),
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
  model: Schema.optional(VibeBossTodayModel),
  modelFallback: Schema.optional(VibeBossTodayModelFallback),
  groupDecisions: Schema.optional(Schema.Record(Schema.String, Groups.Decision)),
  groupReading: Schema.optional(Groups.ReadingSnapshot),
  extractSchedule: Schema.optional(VibeBossTodayExtractSchedule),
  insightSchedule: Schema.optional(VibeBossTodayInsightSchedule),
  /** Older stores have no lower bound for backfill. */
  insightEnabledSince: Schema.optional(Schema.String),
  insightAutoAttempts: Schema.optional(
    Schema.Record(Schema.String, Schema.Struct({ count: Schema.Int, lastAt: Schema.String })),
  ),
  /** Manual and automatic runs share today's error display, but only automatic runs spend attempts. */
  insightTriedAt: Schema.optional(Schema.String),
  insightError: Schema.optional(Schema.NullOr(Schema.String)),
});
type Store = typeof Store.Type;
const decodeStore = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      ...Store.fields,
      extraction: Schema.optional(Schema.Unknown),
    }),
  ),
);
const decodeRecoveryAnchor = Schema.decodeUnknownOption(
  Schema.Struct({ ...ExtractionAnchor.fields, snapshotId: Schema.optional(Schema.Unknown) }),
);
const decodeExtraction = Schema.decodeUnknownOption(Extraction);
const Archive = Schema.Array(VibeBossTodayTodo);
const decodeArchive = Schema.decodeUnknownOption(Schema.fromJsonString(Archive));
const encodeArchive = Schema.encodeSync(Schema.fromJsonString(Archive));
const encodeStore = Schema.encodeSync(Schema.fromJsonString(Store));
const isVibeBossError = Schema.is(VibeBossError);
const legacyFacts = Schema.decodeUnknownSync(LegacyFacts);
const encodeFacts = Schema.encodeSync(Schema.fromJsonString(Facts));
const decodeFacts = Schema.decodeUnknownOption(Schema.fromJsonString(Facts));

const newStore = (): Store => ({
  storeVersion: 0,
  insightEnabledSince: localDate(new Date()),
  todos: [],
  projects: [],
  projectRules: {},
  corrections: [],
  lastRun: null,
  lastSuccessAt: null,
  goalsUpdatedAt: null,
  goalsUpdatedBy: null,
});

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

/** Only a missing file is a new store. A failed read must never authorize a replacement. */
const readStoredText = Effect.fn("Today.readStoredText")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs
    .readFileString(file)
    .pipe(
      Effect.catch((error) =>
        error.reason._tag === "NotFound"
          ? Effect.succeed(null)
          : Effect.fail(fail(`读取待办存档失败，已保留原文件 ${file}`)(error)),
      ),
    );
});

export const readStore = Effect.fn("Today.readStore")(function* () {
  const file = (yield* files).store;
  const raw = yield* readStoredText(file);
  if (raw === null) return newStore();
  const decoded = decodeStore(raw);
  if (decoded._tag === "None")
    return yield* new VibeBossError({ detail: `待办存档格式不完整，已保留原文件 ${file}` });
  const { extraction, ...core } = decoded.value;
  const store: Store = core;
  const progress = decodeExtraction(extraction);
  if (progress._tag === "Some") return { ...store, extraction: progress.value };
  // The fetch window is still useful if the cursor or the snapshot identity was damaged.
  const anchor = decodeRecoveryAnchor(extraction);
  if (anchor._tag === "Some")
    return {
      ...store,
      extraction: {
        ...anchor.value,
        snapshotId: typeof anchor.value.snapshotId === "string" ? anchor.value.snapshotId : "",
        next: 0,
        step: 0,
        added: 0,
        updated: 0,
        gaps: [],
        proof: "",
      },
    };
  return store;
});

const readArchive = Effect.fn("Today.readArchive")(function* () {
  const raw = yield* readStoredText((yield* files).archive);
  if (raw === null) return [];
  const decoded = decodeArchive(raw);
  if (decoded._tag === "None")
    return yield* new VibeBossError({ detail: "归档待办格式不完整，已保留原文件" });
  return decoded.value;
});

export const replaceJson = Effect.fn("Today.replaceJson")(function* (file: string, text: string) {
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
  const paths = yield* files;
  let todos = store.todos;
  if (expired.length > 0) {
    const archive = yield* readArchive().pipe(
      Effect.catch((error) =>
        Effect.logWarning("today archive unreadable; keeping completed to-dos in the main store", {
          file: paths.archive,
          detail: error.detail,
        }).pipe(Effect.as(null)),
      ),
    );
    if (archive !== null) {
      const ids = new Set(expired.map((todo) => todo.id));
      const kept = archive.filter((todo) => !ids.has(todo.id));
      yield* replaceJson(paths.archive, `${encodeArchive([...kept, ...expired])}\n`);
      todos = live;
    }
  }
  yield* replaceJson(
    paths.store,
    `${encodeStore({ ...store, todos, storeVersion: store.storeVersion + 1 })}\n`,
  );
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
interface TodayRuntime {
  agent?: VibeBossTodayState["agent"];
  reminders: VibeBossTodayState["reminders"];
  reminderSyncedAt: number;
  reminderRead: number;
  snoozes: SnoozeResolutions;
}
const runtimeByEnvironment = new WeakMap<ServerConfig.ServerDerivedPaths, TodayRuntime>();

function runtimeFor(config: ServerConfig.ServerDerivedPaths): TodayRuntime {
  let runtime = runtimeByEnvironment.get(config);
  if (!runtime) {
    runtime = {
      reminders: "unavailable",
      reminderSyncedAt: 0,
      reminderRead: 0,
      snoozes: new Map(),
    };
    runtimeByEnvironment.set(config, runtime);
  }
  return runtime;
}

/** Pulls the Mac's reminders into the to-do list, at most every 30 seconds. */
const syncMacReminders = Effect.fn("Today.syncMacReminders")(function* (runtime: TodayRuntime) {
  // Until access is allowed, check on every read so the page notices the switch right away.
  if (runtime.reminders === "ok" && Date.now() - runtime.reminderSyncedAt < REMINDER_SYNC_MS)
    return;
  const request = ++runtime.reminderRead;
  runtime.reminderSyncedAt = Date.now();
  const before = yield* readStore();
  const result = yield* Effect.promise(() => MacCalendar.reminders());
  if (runtime.reminderRead !== request) return;
  runtime.reminders = result.status;
  if (result.status !== "ok") return;
  yield* modifyStore((store) => {
    if (runtime.reminderRead !== request) return store;
    // Local edits win on the affected reminders. Import the rest of the EventKit result now.
    const locallyChanged =
      store.storeVersion === before.storeVersion
        ? undefined
        : changedReminderIds(before.todos, store.todos);
    if (locallyChanged?.size) runtime.reminderSyncedAt = 0;
    const synced = syncReminders({
      todos: store.todos,
      reminders: result.value,
      seen: store.reminderSeen ?? {},
      locallyChanged,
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

export const doubaoSelection = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const current = yield* settings.getSettings.pipe(Effect.orElseSucceed(() => undefined));
  const selected = current && doubaoProvider(current.providerInstances);
  return {
    command: selected?.command,
    automatic: selected !== undefined && selected.id === current?.vibebossAgentDiscovery.doubao,
  };
});

export const doubaoAgent = Effect.gen(function* () {
  const { command, automatic } = yield* doubaoSelection;
  return {
    added: command !== undefined,
    automatic,
    binary: yield* LarkAgent.resolveBinary(command),
  };
});

const extractSchedule = (store: Store, automatic: boolean) => ({
  ...DEFAULT_EXTRACT_SCHEDULE,
  enabled: !automatic && DEFAULT_EXTRACT_SCHEDULE.enabled,
  ...store.extractSchedule,
});

export const getAttention = Effect.fn("Today.getAttention")(function* () {
  const store = yield* readStore();
  const runtime = runtimeFor(yield* ServerConfig.ServerConfig);
  const { attentionTodos, nextSnoozeAt } = yield* attentionView(
    store.todos,
    new Date(),
    store.extractSchedule?.remind !== false,
    runtime.snoozes,
  );
  return { attentionTodos, nextSnoozeAt, storeVersion: store.storeVersion };
});

export const claimNotification = Effect.fn("Today.claimNotification")(function* (
  channel: VibeBossTodayNotificationChannel = "system",
) {
  return yield* Effect.gen(function* () {
    const store = yield* readStore();
    const now = new Date();
    const lastAt = channel === "hud" ? "lastHudNotificationAt" : "lastNotificationAt";
    const remindedOn = channel === "hud" ? "hudRemindedOn" : "remindedOn";
    if (now.getTime() - Date.parse(store[lastAt] ?? "") < NOTIFICATION_INTERVAL_MS)
      return { todo: null };
    const day = localDate(now);
    const claimed = new Set(
      store.todos.filter((item) => item[remindedOn] === day).map((item) => item.id),
    );
    const runtime = runtimeFor(yield* ServerConfig.ServerConfig);
    const view = yield* attentionView(
      store.todos,
      now,
      store.extractSchedule?.remind !== false,
      runtime.snoozes,
    );
    const todo = view.attentionTodos.find((item) => !claimed.has(item.todoId));
    if (!todo) return { todo: null };
    yield* writeStore({
      ...store,
      [lastAt]: now.toISOString(),
      todos: store.todos.map((item) =>
        item.id === todo.todoId ? { ...item, [remindedOn]: day } : item,
      ),
    });
    return { todo };
  }).pipe(storeLock.withPermits(1));
});

const changeLiveTodo = Effect.fn("Today.changeLiveTodo")(function* (
  id: string,
  change: (todo: VibeBossTodayTodo) => VibeBossTodayTodo,
) {
  const store = yield* readStore();
  const found = store.todos.find((todo) => todo.id === id);
  if (!found) return yield* new VibeBossError({ detail: "这条待办已经不在实时列表里" });
  const next = change(found);
  if (next !== found)
    yield* writeStore({
      ...store,
      todos: store.todos.map((todo) => (todo.id === id ? next : todo)),
    });
  return {};
}, storeLock.withPermits(1));

export const undoAutoDone = (id: string) =>
  changeLiveTodo(id, (todo) =>
    todo.done && todo.doneBy === "auto"
      ? {
          ...todo,
          done: false,
          doneAt: undefined,
          doneBy: undefined,
          doneProof: undefined,
          autoDoneOff: true,
          statusEditedAt: nowIso(),
        }
      : todo,
  );
export const restoreShelved = (id: string) =>
  changeLiveTodo(id, (todo) =>
    todo.shelvedAt ? { ...todo, shelvedAt: undefined, shelfOff: true } : todo,
  );
export const unsnooze = (id: string) =>
  changeLiveTodo(id, (todo) =>
    todo.snoozedUntil ? { ...todo, snoozedUntil: undefined, snoozeMode: undefined } : todo,
  );
export const snooze = Effect.fn("Today.snooze")(function* (id: string, mode: VibeBossTodaySnooze) {
  const until = snoozeUntil(mode, new Date());
  return yield* changeLiveTodo(id, (todo) =>
    todo.done || todo.shelvedAt ? todo : { ...todo, snoozedUntil: until, snoozeMode: mode },
  );
});

const fullState = Effect.fn("Today.fullState")(function* (
  store: Store,
  view: ReturnType<typeof cachedAttentionView>,
  runtime: TodayRuntime | undefined,
) {
  const goals = yield* readGoals();
  const hasCustomGoals = Groups.customGoalsId(goals, DEFAULT_GOALS) !== null;
  const reading = hasCustomGoals && store.groupReading?.goalsId ? store.groupReading : null;
  const skipped = reading?.groups.filter((row) => Groups.skipped(row.kind)).length ?? 0;
  return {
    storeVersion: store.storeVersion,
    runtimeStatusKnown: runtime?.agent !== undefined,
    model: store.model ?? null,
    modelFallback: store.modelFallback ?? null,
    hasCustomGoals,
    groupSummary: reading
      ? { read: reading.groups.length - skipped, skipped, updatedAt: reading.updatedAt }
      : null,
    todos: view.todos,
    attentionTodos: view.attentionTodos,
    projects: store.projects,
    goals,
    goalsUpdatedAt: store.goalsUpdatedAt,
    goalsUpdatedBy: store.goalsUpdatedBy,
    running,
    lastRun: store.lastRun,
    schedule: extractSchedule(store, (yield* doubaoSelection).automatic),
    agent: runtime?.agent ?? { added: false, installed: false, signedIn: false },
    reminders: runtime?.reminders ?? "unavailable",
  } satisfies VibeBossTodayState;
});

export const getState = Effect.fn("Today.getState")(function* () {
  const runtime = runtimeFor(yield* ServerConfig.ServerConfig);
  yield* syncMacReminders(runtime);
  const { added, binary } = yield* doubaoAgent;
  const signedIn = yield* Effect.promise(() => LarkAgent.signedIn(binary));
  runtime.agent = { added, installed: LarkAgent.installed(binary), signedIn };
  const store = yield* readStore();
  const view = yield* attentionView(
    store.todos,
    new Date(),
    store.extractSchedule?.remind !== false,
    runtime.snoozes,
  );
  return yield* fullState(store, view, runtime);
});

export const getStateSnapshot = Effect.fn("Today.getStateSnapshot")(function* () {
  const runtime = runtimeByEnvironment.get(yield* ServerConfig.ServerConfig);
  const store = yield* readStore();
  const view = cachedAttentionView(
    store.todos,
    new Date(),
    store.extractSchedule?.remind !== false,
    runtime?.snoozes,
  );
  return yield* fullState(store, view, runtime);
});

const doneChange = (todo: VibeBossTodayTodo, done: boolean): Partial<VibeBossTodayTodo> =>
  done
    ? {
        done: true,
        doneAt: nowIso(),
        statusEditedAt: nowIso(),
        doneBy: undefined,
        doneProof: undefined,
        shelvedAt: undefined,
        snoozedUntil: undefined,
        snoozeMode: undefined,
      }
    : {
        done: false,
        doneAt: undefined,
        doneBy: undefined,
        doneProof: undefined,
        statusEditedAt: nowIso(),
        ...(todo.doneBy === "auto" ? { autoDoneOff: true } : {}),
      };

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
      ...(patch.done === undefined ? {} : doneChange(todo, patch.done)),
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
  // The saved store is the answer. The full read also asks Reminders and the agent's sign-in,
  // which made every tick of a checkbox wait on them.
  return yield* getStateSnapshot();
});

/**
 * Marks many to-dos done, or not done again, in one save. A reminder the Mac refuses to change
 * is left as it was.
 */
export const setDone = Effect.fn("Today.setDone")(function* (
  ids: ReadonlyArray<string>,
  done: boolean,
) {
  const wanted = new Set(ids);
  const store = yield* readStore();
  const changed = new Set<string>();
  for (const todo of store.todos) {
    if (!wanted.has(todo.id) || todo.done === done) continue;
    const reminderId = todo.reminderId;
    if (reminderId !== undefined) {
      const result = yield* Effect.promise(() => MacCalendar.completeReminder(reminderId, done));
      if (result.status !== "ok") continue;
    }
    changed.add(todo.id);
  }
  if (changed.size === 0) return { storeVersion: store.storeVersion };
  yield* writeStore({
    ...store,
    todos: store.todos.map((todo) =>
      changed.has(todo.id) ? { ...todo, ...doneChange(todo, done) } : todo,
    ),
  });
  return { storeVersion: store.storeVersion + 1 };
}, storeLock.withPermits(1));

/** Saves the goals text; `by` is "user" or the agent's conversation title. */
export const saveGoals = Effect.fn("Today.saveGoals")(function* (goals: string, by: string) {
  yield* writeText((yield* files).goals, goals.endsWith("\n") ? goals : `${goals}\n`);
  yield* modifyStore((store) => ({ ...store, goalsUpdatedAt: nowIso(), goalsUpdatedBy: by }));
  return yield* getState();
});

export const goalsText = readGoals;

export const setModel = Effect.fn("Today.setModel")(function* (model: VibeBossTodayModel | null) {
  yield* modifyStore((store) => ({
    ...store,
    model: model?.id === "9" ? undefined : (model ?? undefined),
    modelFallback: undefined,
  }));
  return yield* getState();
});

export function runModel(store: Store): Doubao.RunModel {
  return {
    id: store.model?.id ?? null,
    onRejected: (id) =>
      modifyStore((latest) =>
        latest.model?.id === id
          ? {
              ...latest,
              model: undefined,
              modelFallback: { previousName: latest.model.name, at: nowIso() },
            }
          : latest,
      ),
  };
}

export const getGroupReading = Effect.fn("Today.getGroupReading")(function* () {
  const snapshot = (yield* readStore()).groupReading;
  if (!snapshot?.goalsId || Groups.customGoalsId(yield* readGoals(), DEFAULT_GOALS) === null)
    return Groups.EMPTY_READING;
  const { groups, window, alwaysReadMessages, quietGroups, judgedAt } = snapshot;
  return { groups, window, alwaysReadMessages, quietGroups, judgedAt };
});

export const groupPlan = Effect.fn("Today.groupPlan")(function* (goals: string) {
  const cache = (yield* readStore()).groupDecisions ?? {};
  const goalsId = Groups.customGoalsId(goals, DEFAULT_GOALS);
  const now = nowIso();
  return { cache, goalsId, now, skip: Groups.skippedForFetch(cache, goalsId, now) };
});

const groupLock = Semaphore.makeUnsafe(1);
export const prepareGroups = Effect.fn("Today.prepareGroups")(function* (
  facts: Facts,
  goals: string,
  dir: string,
  model: Doubao.RunModel,
  publish: boolean,
  plan?: Effect.Success<ReturnType<typeof groupPlan>>,
) {
  const cache = { ...(yield* readStore()).groupDecisions };
  const goalsId = plan ? plan.goalsId : Groups.customGoalsId(goals, DEFAULT_GOALS);
  const now = plan?.now ?? nowIso();
  // Only an omitted group depends on the decision made before the fetch. Other groups can reuse
  // a judgment the concurrent consumer has already published under this lock.
  for (const id of facts.skippedChatIds ?? []) {
    const frozen = plan?.cache[id];
    if (frozen) cache[id] = frozen;
  }
  const result = yield* Groups.judgeGroups(facts, goals, goalsId, cache, dir, model, now);
  yield* modifyStore((latest) => {
    const decisions = { ...latest.groupDecisions };
    for (const [id, decision] of Object.entries(result.updates)) {
      if (!decisions[id] || Date.parse(decisions[id].windowEnd) <= Date.parse(decision.windowEnd))
        decisions[id] = decision;
    }
    const currentEnd = latest.groupReading?.window?.end;
    const show = publish && (!currentEnd || Date.parse(currentEnd) <= Date.parse(facts.end!));
    return {
      ...latest,
      groupDecisions: decisions,
      groupReading: show ? result.reading : latest.groupReading,
    };
  });
  return result.excluded;
}, groupLock.withPermits(1));

/** Freeze this consumer’s window after the shared incremental fetch. */
export const fetchFacts = Effect.fn("Today.fetchFacts")(function* (
  dir: string,
  start: string,
  end: string,
  model?: Doubao.RunModel,
  skip: readonly string[] = [],
) {
  const paths = yield* files;
  const path = yield* Path.Path;
  const facts = yield* TodayMessages.sync(paths.dir, start, end, skip, model);
  yield* replaceJson(path.join(dir, "facts.json"), encodeFacts(facts));
  return facts;
});

const runExtraction = Effect.fn("Today.runExtraction")(function* (readMerged: ReadMerged) {
  const paths = yield* files;
  const path = yield* Path.Path;
  const store = yield* readStore();
  const model = runModel(store);
  const pending = store.extraction;
  const windowValid = pending && validWindow(pending.start, pending.end);
  const saved = windowValid
    ? decodeFacts(yield* readText(path.join(paths.work, "facts.json")))
    : null;
  const matching =
    pending &&
    saved?._tag === "Some" &&
    saved.value.start === pending.start &&
    saved.value.end === pending.end &&
    (fingerprint(saved.value) === pending.snapshotId ||
      (pending.excludedChatIds === undefined &&
        fingerprint(legacyFacts(saved.value)) === pending.snapshotId))
      ? saved.value
      : null;
  const trustedWindow =
    pending &&
    windowValid &&
    (pending.goals === undefined) === (pending.excludedChatIds === undefined) &&
    pending.proof === sealExtraction(pending).proof
      ? pending
      : undefined;
  const savedScope = trustedWindow?.excludedChatIds ?? []; // Legacy progress counted every message.
  const refetchScope = trustedWindow?.gaps.length === 0 ? savedScope : [];
  const goals = trustedWindow?.goals ?? (yield* readGoals());
  const plan = pending ? undefined : yield* groupPlan(goals);
  let facts: Facts;
  if (matching) {
    facts = matching;
  } else {
    if (pending) {
      if (!windowValid)
        return yield* new VibeBossError({ detail: "无法确认中断前的取数时间范围，已保留进度" });
      // Keep the original bounds and conservative scope if the fetch fails or the process exits.
      const scope =
        trustedWindow?.goals === undefined
          ? undefined
          : { goals: trustedWindow.goals, excludedChatIds: refetchScope };
      const reset = restartExtraction(pending, [], scope);
      yield* modifyStore((latest) => ({ ...latest, extraction: reset }));
    }
    const now = new Date();
    facts = yield* fetchFacts(
      paths.work,
      pending?.start ?? localIso(windowStart(now, store.lastSuccessAt)),
      pending?.end ?? localIso(now),
      model,
      plan?.skip,
    );
  }
  // A new decision during recovery could remove messages the previous run was still due to process.
  let excludedChatIds = savedScope;
  if (!pending) excludedChatIds = yield* prepareGroups(facts, goals, paths.work, model, true, plan);
  else if (!matching) excludedChatIds = facts.gaps.length ? [] : refetchScope;
  const filtered = humanMessages(Groups.filterFacts(facts, excludedChatIds));
  // Older fetches encoded an unidentified sender as false. Only a positive self match survives recovery.
  const humans = (
    matching && facts.selfIdentityKnown === undefined
      ? filtered.map((m) => (m.fromSelf === false ? { ...m, fromSelf: undefined } : m))
      : filtered
  ).toSorted((a, b) =>
    pending && facts.selfIdentityKnown === undefined
      ? a.at.localeCompare(b.at)
      : Date.parse(a.at) - Date.parse(b.at),
  );
  const anchor = { start: facts.start!, end: facts.end!, snapshotId: fingerprint(facts) };
  let progress: Extraction;
  if (
    matching &&
    trustedWindow &&
    validPosition(trustedWindow.next, trustedWindow.step, humans.length)
  ) {
    progress =
      trustedWindow.excludedChatIds === undefined
        ? sealExtraction({ ...trustedWindow, ...anchor, goals, excludedChatIds })
        : trustedWindow;
  } else {
    progress = restartExtraction(anchor, gapLabels(facts), { goals, excludedChatIds });
  }
  if (progress !== pending) {
    const initial = progress;
    yield* modifyStore((latest) => ({ ...latest, extraction: initial }));
  }
  const clock = new Date(progress.end);
  while (progress.next < humans.length) {
    const snapshot = yield* readStore();
    const through = Date.now();
    const candidatesFor = (batch: readonly FactMessage[]) =>
      followupCandidates(snapshot.todos, clock.getTime(), through, batch);
    const step = progress.step + 1;
    running = { phase: "judging", startedAt: running?.startedAt ?? nowIso(), step };
    const judged = yield* Doubao.askBatch({
      dir: paths.work,
      stage: "judge",
      model,
      messages: humans,
      next: progress.next,
      step,
      prompt: (messages) =>
        judgePrompt({
          facts: { messages, gaps: [] },
          candidates: candidatesFor(messages),
          goals,
          projects: snapshot.projects,
          projectRules: snapshot.projectRules,
          corrections: snapshot.corrections,
          today: localDate(clock),
        }),
    });
    const candidates = candidatesFor(judged.batch);
    const drafts = parseReply(judged.text);
    if (drafts === null)
      return yield* new VibeBossError({ detail: "Doubao Work 的回复里没有待办清单" });
    const before = progress;
    yield* modifyStore((latest) => {
      const result = applyTodoDrafts({
        drafts: restoreDrafts(drafts, judged.batch),
        facts: { messages: judged.batch, gaps: [], end: before.end },
        candidates,
        todos: latest.todos,
        projectRules: latest.projectRules,
        now: nowIso(),
        autoDone: latest.extractSchedule?.autoDone !== false,
        newId: () => NodeCrypto.randomUUID(),
      });
      const projects = [
        ...new Set([
          ...latest.projects,
          ...result.todos.slice(0, result.added).map((todo) => todo.project),
        ]),
      ];
      const changed = new Set([...(before.autoDoneIds ?? []), ...result.autoDoneIds]);
      const autoDoneIds = result.todos
        .filter((t) => t.doneBy === "auto" && changed.has(t.id))
        .map((t) => t.id);
      progress = sealExtraction({
        ...before,
        autoDoneIds,
        autoDone: autoDoneIds.length,
        shelved: 0,
        next: before.next + judged.batch.length,
        step,
        added: before.added + result.added,
        updated: before.updated + result.updated,
      });
      return { ...latest, todos: result.todos, projects, extraction: progress };
    });
  }
  const completed = progress;
  const snapshot = yield* readStore();
  const matches =
    snapshot.extractSchedule?.autoDone === false
      ? null
      : yield* judgeExternal(
          snapshot.todos,
          snapshot.lastSuccessAt ?? completed.start,
          completed.end,
          paths.work,
          model,
          readMerged,
        );
  yield* modifyStore((latest) => {
    const at = nowIso();
    const autoDoneIds = new Set(completed.autoDoneIds);
    const todos = latest.todos.map((todo) => {
      const next =
        latest.extractSchedule?.autoDone === false
          ? todo
          : applyExternal(todo, matches?.get(todo.id), at);
      if (next !== todo) autoDoneIds.add(todo.id);
      return next;
    });
    const final =
      latest.extractSchedule?.shelf === false
        ? { todos, shelved: 0 }
        : shelveQuietTodos(todos, facts, excludedChatIds, completed.end);
    return {
      ...latest,
      todos: final.todos,
      extraction: undefined,
      lastSuccessAt: new Date(completed.end).toISOString(),
      lastRun: {
        at,
        messages: completed.next,
        added: completed.added,
        updated: completed.updated,
        autoDone: todos.filter((t) => t.doneBy === "auto" && autoDoneIds.has(t.id)).length,
        shelved: final.shelved,
        gaps: completed.gaps,
        error: null,
      },
    };
  });
});

export const extract = Effect.fn("Today.extract")(function* (
  readMerged: ReadMerged = () => Effect.succeed([]),
) {
  yield* runExtraction(readMerged).pipe(
    Effect.catchCause((cause) =>
      Effect.gen(function* () {
        const reason = cause.reasons.find((item) => item._tag === "Fail");
        const detail =
          reason?._tag === "Fail" && isVibeBossError(reason.error)
            ? reason.error.detail
            : "提取失败";
        yield* modifyStore((store) => ({
          ...store,
          lastRun: {
            at: nowIso(),
            messages: store.extraction?.next ?? 0,
            added: store.extraction?.added ?? 0,
            updated: store.extraction?.updated ?? 0,
            autoDone: store.extraction?.autoDone ?? 0,
            shelved: store.extraction?.shelved ?? 0,
            gaps: store.extraction?.gaps ?? [],
            error: detail,
          },
        }));
        yield* Effect.logWarning("today extraction failed", { detail });
      }),
    ),
    Effect.ensuring(Effect.sync(() => (running = null))),
  );
});

/** Starts an extraction in the background; fails when one is running or the agent is signed out. */
export const startExtract = Effect.fn("Today.startExtract")(function* (readMerged: ReadMerged) {
  if (running !== null) return yield* getState();
  const { added, binary } = yield* doubaoAgent;
  if (!added) {
    return yield* new VibeBossError({ detail: "先在「智能体提供方」里添加 Doubao Work" });
  }
  if (!LarkAgent.installed(binary)) {
    return yield* new VibeBossError({ detail: "这台电脑没有安装 Doubao Work" });
  }
  if (!(yield* Effect.promise(() => LarkAgent.signedIn(binary, true)))) {
    return yield* new VibeBossError({ detail: "Doubao Work 未登录" });
  }
  if (running !== null) return yield* getState();
  running = { phase: "fetching", startedAt: nowIso() };
  const context = yield* Effect.context<
    FileSystem.FileSystem | Path.Path | ServerConfig.ServerConfig
  >();
  yield* extract(readMerged).pipe(
    Effect.provideService(Doubao.RunBinary, binary),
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
  yield* modifyStore((store) => ({
    ...store,
    extractSchedule: {
      ...schedule,
      times,
      autoDone: schedule.autoDone ?? store.extractSchedule?.autoDone ?? true,
      shelf: schedule.shelf ?? store.extractSchedule?.shelf ?? true,
      remind: schedule.remind ?? store.extractSchedule?.remind ?? true,
    },
  }));
  return yield* getState();
});

/**
 * Whether a scheduled run is due: the user has opened Today before, the agent is signed in, and
 * nothing ran since the latest scheduled time that has passed today.
 */
export const extractDue = Effect.fn("Today.extractDue")(function* () {
  if (running !== null) return false;
  const { added, binary, automatic } = yield* doubaoAgent;
  if (!added || !LarkAgent.installed(binary)) return false;
  const raw = yield* readText((yield* files).store);
  if (raw === null) return false;
  const store = yield* readStore();
  const runAt = extractSlot(extractSchedule(store, automatic), new Date());
  if (runAt === null) return false;
  const last = store.lastRun === null ? 0 : Date.parse(store.lastRun.at);
  if (last >= runAt.getTime()) return false;
  return yield* Effect.promise(() => LarkAgent.signedIn(binary, true));
});

/** Marks Today as in use, so the daily run starts. */
export const touch = Effect.fn("Today.touch")(function* () {
  yield* Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const file = (yield* files).store;
    if (!(yield* fs.exists(file).pipe(Effect.mapError(fail(`无法检查待办存档 ${file}`)))))
      yield* writeStore(newStore());
  }).pipe(storeLock.withPermits(1));
});

/** Opens the System Settings pane, then checks again on the next read. */
export const openPrivacy = Effect.fn("Today.openPrivacy")(function* (
  pane: "calendars" | "reminders" | "accounts",
) {
  yield* Effect.promise(() => MacCalendar.openPrivacy(pane));
  runtimeFor(yield* ServerConfig.ServerConfig).reminderSyncedAt = 0;
  return {};
});
