// VibeBoss: the daily work insight on the Today page. Like the to-do extraction, the Lark agent
// runs the fixed fetch, then writes the report from facts in a tool-free prompt. One report per
// local day, kept as `insights/<date>.json`.
// oxlint-disable effecttsgo/global-date, effecttsgo/global-date-in-effect -- the report follows the machine's local day and clock.
import { VibeBossError } from "@t3tools/contracts/vibeboss";
import {
  VibeBossTodayInsight,
  VibeBossTodayMeeting,
  VibeBossTodayTodo,
  type VibeBossTodayInsights,
  type VibeBossTodayInsightSchedule,
} from "@t3tools/contracts/vibebossToday";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import type * as ServerConfig from "../../config.ts";
import type * as ServerSettings from "../../serverSettings.ts";
import * as LarkAgent from "./LarkAgent.ts";
import * as Today from "./Today.ts";
import { fingerprint, validPosition, validWindow } from "./TodayCheckpoint.ts";
import * as Doubao from "./TodayDoubao.ts";
import { filterFacts } from "./TodayGroups.ts";
import {
  buildInsight,
  compute,
  DEFAULT_INSIGHT_SCHEDULE,
  dueInsightDate,
  insightPrompt,
  parseInsightReply,
  parsePicks,
  pickPrompt,
  recordInsightAttempt,
} from "./TodayInsightLogic.ts";
import {
  Facts,
  fittingCount,
  humanMessages,
  localDate,
  localIso,
  windowStart,
  type FactMessage,
} from "./TodayLogic.ts";
import { restoreReport } from "./TodayMessageIds.ts";
import * as TodayWake from "./TodayWake.ts";

const DAY_MS = 86_400_000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const canWriteDay = (date: string, today: string) =>
  DATE.test(date) && date <= today && localDate(new Date(date + "T00:00:00")) === date;

const decodeInsight = Schema.decodeUnknownOption(Schema.fromJsonString(VibeBossTodayInsight));
const encodeInsight = Schema.encodeSync(Schema.fromJsonString(VibeBossTodayInsight));
const isVibeBossError = Schema.is(VibeBossError);

let running: VibeBossTodayInsights["running"] = null;
/** Past-day errors are transient. Today's error is saved for the selected day's view. */
const pastErrors = new Map<string, string>();

const reportDays = Effect.fn("TodayInsight.reportDays")(function* (scheduled = false) {
  const fs = yield* FileSystem.FileSystem;
  const dir = (yield* Today.files).insights;
  // An unreadable directory can't establish that a scheduled run would not overwrite a report.
  const names = yield* fs
    .readDirectory(dir)
    .pipe(
      Effect.catch((error) =>
        scheduled && error.reason._tag !== "NotFound"
          ? Effect.fail(new VibeBossError({ detail: "无法检查已有工作洞察", cause: error }))
          : Effect.succeed([]),
      ),
    );
  return names
    .map((name) => name.replace(/\.json$/, ""))
    .filter((name) => DATE.test(name))
    .toSorted()
    .toReversed();
});

const pendingDays = Effect.fn("TodayInsight.pendingDays")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = (yield* Today.files).insightWork;
  const names = yield* fs.readDirectory(dir).pipe(Effect.orElseSucceed(() => []));
  const pending: string[] = [];
  const today = localDate(new Date());
  for (const date of names.filter((name) => canWriteDay(name, today))) {
    const files = yield* fs
      .readDirectory(path.join(dir, date))
      .pipe(Effect.orElseSucceed((): string[] => []));
    if (files.includes("progress.json") || files.includes("input.json")) pending.push(date);
  }
  return pending.toSorted().toReversed();
});

const readReport = Effect.fn("TodayInsight.readReport")(function* (date: string) {
  const path = yield* Path.Path;
  const raw = yield* Today.readText(path.join((yield* Today.files).insights, `${date}.json`));
  if (raw === null) return null;
  const decoded = decodeInsight(raw);
  return decoded._tag === "Some" ? decoded.value : null;
});

const insightSchedule = (
  store: Effect.Success<ReturnType<typeof Today.readStore>>,
  automatic: boolean,
) =>
  store.insightSchedule ??
  (automatic ? { ...DEFAULT_INSIGHT_SCHEDULE, enabled: false } : DEFAULT_INSIGHT_SCHEDULE);

/** The report days, one report (the asked day, or the newest), the schedule and progress. */
export const insights = Effect.fn("TodayInsight.insights")(function* (date: string | null) {
  const days = yield* reportDays();
  const store = yield* Today.readStore();
  const day = date !== null && DATE.test(date) ? date : (days[0] ?? null);
  const errorDay = day ?? localDate(new Date());
  const triedDay =
    store.insightTriedAt === undefined ? null : localDate(new Date(store.insightTriedAt));
  return {
    days,
    pendingDays: yield* pendingDays(),
    report: day === null ? null : yield* readReport(day),
    schedule: insightSchedule(store, (yield* Today.doubaoSelection).automatic),
    running,
    lastError:
      pastErrors.get(errorDay) ?? (triedDay === errorDay ? store.insightError : undefined) ?? null,
  } satisfies VibeBossTodayInsights;
});

export const setSchedule = Effect.fn("TodayInsight.setSchedule")(function* (
  schedule: VibeBossTodayInsightSchedule,
) {
  if (!/^\d{2}:\d{2}$/.test(schedule.time)) {
    return yield* new VibeBossError({ detail: "时间格式不对" });
  }
  yield* Today.modifyStore((store) => ({ ...store, insightSchedule: schedule }));
  return yield* insights(null);
});

/** A past day is written as if at its scheduled time, so it reads that morning's messages. */
const reportClock = (date: string, schedule: VibeBossTodayInsightSchedule) => {
  const real = new Date();
  if (date >= localDate(real)) return real;
  const [hours, minutes] = schedule.time.split(":").map(Number);
  const at = new Date(`${date}T00:00:00`);
  at.setHours(hours ?? 9, minutes ?? 0, 0, 0);
  return at;
};

const ReportInput = Schema.Struct({
  start: Schema.String,
  end: Schema.String,
  facts: Facts,
  goals: Schema.String,
  todos: Schema.Array(VibeBossTodayTodo),
  meetings: Schema.Array(VibeBossTodayMeeting),
});
const Selection = Schema.Struct({
  next: Schema.Number,
  step: Schema.Number,
  picks: Schema.Array(Schema.Struct({ id: Schema.String, note: Schema.String })),
});
const SavedInput = Schema.Struct({ ...ReportInput.fields, snapshotId: Schema.String });
const SavedSelection = Schema.Struct({ ...Selection.fields, proof: Schema.String });
const StagedReport = Schema.Struct({ ...VibeBossTodayInsight.fields, proof: Schema.String });
const encodeInput = Schema.encodeSync(Schema.fromJsonString(ReportInput));
const encodeSavedInput = Schema.encodeSync(Schema.fromJsonString(SavedInput));
const encodeSelection = Schema.encodeSync(Schema.fromJsonString(SavedSelection));
const encodeStaged = Schema.encodeSync(Schema.fromJsonString(StagedReport));
const decodeInput = Schema.decodeUnknownOption(Schema.fromJsonString(SavedInput));
const decodeSelection = Schema.decodeUnknownOption(Schema.fromJsonString(SavedSelection));
const decodeStaged = Schema.decodeUnknownOption(Schema.fromJsonString(StagedReport));

function checkedInput(raw: string | null, date: string) {
  const decoded = decodeInput(raw);
  if (decoded._tag === "None") return null;
  const { snapshotId, ...input } = decoded.value;
  return validWindow(input.start, input.end) &&
    localDate(new Date(input.end)) === date &&
    input.start === input.facts.start &&
    input.end === input.facts.end &&
    snapshotId === fingerprint(encodeInput(input))
    ? { input, snapshotId }
    : null;
}

function selectionProof(snapshotId: string, selection: typeof Selection.Type) {
  return fingerprint(snapshotId, selection.next, selection.step, selection.picks);
}

function stagedReportMatches(raw: string | null, snapshotId: string, date: string, end: string) {
  const decoded = decodeStaged(raw);
  if (decoded._tag === "None") return false;
  const { proof, ...report } = decoded.value;
  return (
    report.date === date &&
    Date.parse(report.generatedAt) === Date.parse(end) &&
    proof === fingerprint(snapshotId, encodeInsight(report))
  );
}

const reportInput = Effect.fn("TodayInsight.reportInput")(function* (
  date: string,
  model: Doubao.RunModel,
) {
  const paths = yield* Today.files;
  const now = reportClock(
    date,
    (yield* Today.readStore()).insightSchedule ?? DEFAULT_INSIGHT_SCHEDULE,
  );
  const previous = (yield* reportDays()).find((day) => day < date);
  const since =
    previous === undefined ? null : ((yield* readReport(previous))?.generatedAt ?? null);
  const start = localIso(
    new Date(Math.min(windowStart(now, since).getTime(), now.getTime() - DAY_MS)),
  );
  const end = localIso(now);
  const goals = yield* Today.goalsText();
  const plan = yield* Today.groupPlan(goals);
  const raw = yield* Today.fetchFacts(paths.insightWork, start, end, model, plan.skip);
  const excluded = yield* Today.prepareGroups(
    raw,
    goals,
    paths.insightWork,
    model,
    date === localDate(new Date()),
    plan,
  );
  const facts = filterFacts(raw, excluded);
  const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const calendar = yield* Today.meetings(
    dayStart.toISOString(),
    new Date(dayStart.getTime() + DAY_MS).toISOString(),
  );
  return {
    start,
    end,
    facts,
    goals,
    todos: (yield* Today.readStore()).todos,
    meetings: calendar.meetings,
  };
});

/** Renaming the completed checkpoint publishes the report and consumes its resume marker at once. */
const publishSelection = Effect.fn("TodayInsight.publishSelection")(function* (
  progressFile: string,
  reportFile: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(path.dirname(reportFile), { recursive: true });
  yield* fs.rename(progressFile, reportFile);
  yield* fs.remove(path.dirname(progressFile), { recursive: true }).pipe(Effect.ignore);
});

export const writeReport = Effect.fn("TodayInsight.writeReport")(function* (
  date: string,
  budget = Doubao.PROMPT_LIMIT,
) {
  const startedAt = Date.now();
  const limit = Math.min(budget, Doubao.PROMPT_LIMIT);
  const paths = yield* Today.files;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = path.join(paths.insightWork, date);
  const inputFile = path.join(dir, "input.json");
  const progressFile = path.join(dir, "progress.json");
  const reportFile = path.join(paths.insights, `${date}.json`);
  const rawProgress = yield* Today.readText(progressFile);
  const rawInput = yield* Today.readText(inputFile);
  let saved = checkedInput(rawInput, date);
  if (
    saved &&
    rawProgress === null &&
    stagedReportMatches(yield* Today.readText(reportFile), saved.snapshotId, date, saved.input.end)
  ) {
    // Publishing consumed the marker, but the process may have exited before removing input.json.
    saved = null;
  }
  if (saved && stagedReportMatches(rawProgress, saved.snapshotId, date, saved.input.end))
    return yield* publishSelection(progressFile, reportFile);
  const model = Today.runModel(yield* Today.readStore());
  const input = saved?.input ?? (yield* reportInput(date, model));
  const now = new Date(input.end);
  const computed = compute({ todos: input.todos, meetings: input.meetings, now });
  const messages = humanMessages(input.facts).toSorted((a, b) => a.at.localeCompare(b.at));
  const prompt = (rows: readonly FactMessage[], notes?: ReadonlyMap<string, string>) =>
    insightPrompt({
      facts: { messages: rows, gaps: [] },
      goals: input.goals,
      meetings: input.meetings,
      computed,
      now,
      ...(notes ? { notes } : {}),
    });
  const status = {
    phase: "writing" as const,
    startedAt: running?.startedAt ?? new Date(startedAt).toISOString(),
    date,
  };
  running = status;
  if (prompt([]).length > limit)
    return yield* new VibeBossError({
      detail: "去掉飞书消息后，目标、待办和会议仍超过单次写报告上限",
    });
  let selectionSnapshotId: string | null = null;
  let reportRows = messages;
  let reply: string | null = null;
  if (!saved) {
    const direct = prompt(messages);
    if (direct.length <= limit) {
      const result = yield* Doubao.ask(paths.insightWork, "write", direct, undefined, model);
      if (result.error === null) reply = result.text;
      else if (!result.tooLong || !messages.length)
        return yield* new VibeBossError({ detail: result.error });
    }
  }
  if (reply === null) {
    const snapshotId = saved?.snapshotId ?? fingerprint(encodeInput(input));
    selectionSnapshotId = snapshotId;
    if (!saved) yield* Today.replaceJson(inputFile, encodeSavedInput({ ...input, snapshotId }));
    const progress = decodeSelection(rawProgress);
    let selection: typeof Selection.Type = { next: 0, step: 0, picks: [] };
    const save = (position: typeof Selection.Type) =>
      Today.replaceJson(
        progressFile,
        encodeSelection({ ...position, proof: selectionProof(snapshotId, position) }),
      );
    if (
      saved &&
      progress._tag === "Some" &&
      validPosition(progress.value.next, progress.value.step, messages.length) &&
      progress.value.proof === selectionProof(snapshotId, progress.value)
    ) {
      selection = progress.value;
    } else {
      yield* save(selection);
    }
    while (selection.next < messages.length) {
      const step = selection.step + 1;
      running = { ...status, step };
      const judged = yield* Doubao.askBatch({
        dir: paths.insightWork,
        stage: "pick",
        model,
        messages,
        next: selection.next,
        step,
        limit,
        prompt: (rows) => pickPrompt(rows, input.goals),
      });
      const picks = parsePicks(judged.text, judged.batch);
      if (picks === null)
        return yield* new VibeBossError({ detail: "Doubao Work 的回复里没有可用的消息编号清单" });
      selection = {
        next: selection.next + judged.batch.length,
        step,
        picks: [...selection.picks, ...picks],
      };
      yield* save(selection);
    }
    running = status;
    const notes = new Map(selection.picks.map((pick) => [pick.id, pick.note]));
    const picked = messages.filter((message) => notes.has(message.id));
    // Keep the latest evidence, including later replies, when the final report cannot hold it all.
    const latest = (n: number) => picked.slice(picked.length - n);
    let count = fittingCount(picked.length, (n) => prompt(latest(n), notes).length <= limit);
    while (true) {
      reportRows = latest(count);
      const result = yield* Doubao.ask(
        paths.insightWork,
        "write",
        prompt(reportRows, notes),
        undefined,
        model,
      );
      if (result.error === null) {
        reply = result.text;
        break;
      }
      if (!result.tooLong || count === 0) return yield* new VibeBossError({ detail: result.error });
      count = Math.floor(count / 2);
    }
  }
  const parsed = parseInsightReply(reply);
  if (parsed === null) return yield* new VibeBossError({ detail: "Doubao Work 的回复里没有报告" });
  const report = buildInsight({
    reply: restoreReport(parsed, reportRows),
    facts: { messages: reportRows, gaps: input.facts.gaps },
    readMessages: messages.length,
    todos: input.todos,
    meetings: input.meetings.length,
    computed,
    now,
    durationMs: Date.now() - startedAt,
  });
  if (selectionSnapshotId !== null) {
    const proof = fingerprint(selectionSnapshotId, encodeInsight(report));
    yield* Today.replaceJson(progressFile, encodeStaged({ ...report, proof }));
    yield* publishSelection(progressFile, reportFile);
  } else {
    yield* Today.replaceJson(reportFile, encodeInsight(report) + "\n");
    if (rawInput !== null || rawProgress !== null) {
      yield* fs.remove(progressFile, { force: true }).pipe(Effect.ignore);
      yield* fs.remove(inputFile, { force: true }).pipe(Effect.ignore);
      yield* fs.remove(dir).pipe(Effect.ignore);
    }
  }
});

const todayInUse = Effect.fn("TodayInsight.todayInUse")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Today.files;
  return yield* fs
    .exists(paths.store)
    .pipe(Effect.mapError((cause) => new VibeBossError({ detail: "无法检查待办存档", cause })));
});

const scheduledDate = (
  store: Effect.Success<ReturnType<typeof Today.readStore>>,
  published: readonly string[],
  now: Date,
  automatic: boolean,
) =>
  dueInsightDate(
    now,
    insightSchedule(store, automatic),
    published,
    store.insightAutoAttempts,
    store.insightEnabledSince,
  );

/** Manual and scheduled starts must claim the same writer before any asynchronous checks. */
export const launchInsight = Effect.fn("TodayInsight.launchInsight")(function* (
  date: string,
  source: "manual" | "auto",
) {
  const today = localDate(new Date());
  if (!canWriteDay(date, today)) {
    return yield* new VibeBossError({ detail: "只能生成今天或以前的报告" });
  }
  if (running !== null) return null;
  const claim = { phase: "fetching" as const, startedAt: new Date().toISOString(), date };
  running = claim;
  const auto = source === "auto";
  return yield* Effect.gen(function* () {
    const { added, binary, automatic } = yield* Today.doubaoAgent;
    const blocked = !added
      ? "先在「智能体提供方」里添加 Doubao Work"
      : !LarkAgent.installed(binary)
        ? "这台电脑没有安装 Doubao Work"
        : !(yield* Effect.promise(() => LarkAgent.signedIn(binary, true)))
          ? "Doubao Work 未登录"
          : null;
    if (blocked !== null) {
      if (auto) return null;
      return yield* new VibeBossError({ detail: blocked });
    }
    // The writer claim stabilizes published reports, but the schedule can still change
    // while listing them. Recheck it under the same lock that spends the attempt.
    if (auto && !(yield* todayInUse())) return null;
    const published = auto ? yield* reportDays(true) : [];
    let accepted = false;
    yield* Today.modifyStore((store) => {
      const now = new Date();
      if (auto && scheduledDate(store, published, now, automatic) !== date) return store;
      accepted = true;
      const next = auto
        ? {
            ...store,
            insightAutoAttempts: recordInsightAttempt(
              store.insightAutoAttempts,
              date,
              "started",
              now.toISOString(),
            ),
          }
        : store;
      if (date === today) return { ...next, insightTriedAt: claim.startedAt, insightError: null };
      return store.insightTriedAt !== undefined &&
        localDate(new Date(store.insightTriedAt)) === date
        ? { ...next, insightError: null }
        : next;
    });
    if (!accepted) return null;
    pastErrors.delete(date);
    const context = yield* Effect.context<
      | FileSystem.FileSystem
      | Path.Path
      | ServerConfig.ServerConfig
      | ServerSettings.ServerSettingsService
    >();
    return yield* writeReport(date).pipe(
      Effect.provideService(Doubao.RunBinary, binary),
      Effect.catchCause((cause) =>
        Effect.gen(function* () {
          const reason = cause.reasons.find((item) => item._tag === "Fail");
          const detail =
            reason !== undefined && reason._tag === "Fail" && isVibeBossError(reason.error)
              ? reason.error.detail
              : "生成失败";
          if (date !== today) pastErrors.set(date, detail);
          if (auto || date === today) {
            const failedAt = new Date().toISOString();
            yield* Today.modifyStore((latest) => ({
              ...latest,
              ...(date === today ? { insightError: detail } : {}),
              ...(auto
                ? {
                    insightAutoAttempts: recordInsightAttempt(
                      latest.insightAutoAttempts,
                      date,
                      "failed",
                      failedAt,
                    ),
                  }
                : {}),
            }));
          }
          yield* Effect.logWarning("today insight failed", { cause });
        }).pipe(Effect.ignore),
      ),
      Effect.ensuring(Effect.sync(() => (running = null))),
      Effect.provideContext(context),
      Effect.forkDetach,
    );
  }).pipe(
    Effect.onExit((exit) =>
      Effect.sync(() => {
        if ((Exit.isFailure(exit) || exit.value === null) && running === claim) running = null;
      }),
    ),
  );
});

export const startInsight = Effect.fn("TodayInsight.startInsight")(function* (
  asked: string | null,
) {
  const date = asked ?? localDate(new Date());
  yield* launchInsight(date, "manual");
  return yield* insights(date);
});

export const insightDue = Effect.fn("TodayInsight.insightDue")(function* () {
  if (running !== null) return null;
  const { added, binary, automatic } = yield* Today.doubaoAgent;
  if (!added || !LarkAgent.installed(binary) || !(yield* todayInUse())) return null;
  const store = yield* Today.readStore();
  if (!insightSchedule(store, automatic).enabled) return null;
  const date = scheduledDate(store, yield* reportDays(true), new Date(), automatic);
  if (date === null || !(yield* TodayWake.isAwake())) return null;
  return date;
});
