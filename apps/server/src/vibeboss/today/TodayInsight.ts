// VibeBoss: the daily work insight on the Today page. Like the to-do extraction, the Lark agent
// runs the fixed fetch, then writes the report from facts in a tool-free prompt. One report per
// local day, kept as `insights/<date>.json`.
// @effect-diagnostics globalDate:off globalDateInEffect:off - the report follows the machine's local day and clock.
import {
  VibeBossError,
  VibeBossTodayInsight,
  type VibeBossTodayInsightSchedule,
  type VibeBossTodayInsights,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import type * as ServerConfig from "../../config.ts";
import type * as ServerSettings from "../../serverSettings.ts";
import * as LarkAgent from "./LarkAgent.ts";
import * as Today from "./Today.ts";
import {
  buildInsight,
  compute,
  DEFAULT_INSIGHT_SCHEDULE,
  insightPrompt,
  parseInsightReply,
  scheduledAt,
} from "./TodayInsightLogic.ts";
import { localDate, localIso, windowStart } from "./TodayLogic.ts";

const WRITE_TIMEOUT_MS = 8 * 60_000;
const DAY_MS = 86_400_000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const decodeInsight = Schema.decodeUnknownOption(Schema.fromJsonString(VibeBossTodayInsight));
const encodeInsight = Schema.encodeSync(Schema.fromJsonString(VibeBossTodayInsight));
const isVibeBossError = Schema.is(VibeBossError);

let running: VibeBossTodayInsights["running"] = null;
/** Failed past-day runs by day; today's failure is kept in the store so the schedule sees it. */
const pastErrors = new Map<string, string>();

const reportDays = Effect.fn("TodayInsight.reportDays")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const dir = (yield* Today.files).insights;
  const names = yield* fs.readDirectory(dir).pipe(Effect.orElseSucceed(() => []));
  return names
    .map((name) => name.replace(/\.json$/, ""))
    .filter((name) => DATE.test(name))
    .toSorted()
    .toReversed();
});

const readReport = Effect.fn("TodayInsight.readReport")(function* (date: string) {
  const path = yield* Path.Path;
  const raw = yield* Today.readText(path.join((yield* Today.files).insights, `${date}.json`));
  if (raw === null) return null;
  const decoded = decodeInsight(raw);
  return decoded._tag === "Some" ? decoded.value : null;
});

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
    report: day === null ? null : yield* readReport(day),
    schedule: store.insightSchedule ?? DEFAULT_INSIGHT_SCHEDULE,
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

const writeReport = Effect.fn("TodayInsight.writeReport")(function* (date: string) {
  const startedAt = Date.now();
  const paths = yield* Today.files;
  const path = yield* Path.Path;
  const now = reportClock(
    date,
    (yield* Today.readStore()).insightSchedule ?? DEFAULT_INSIGHT_SCHEDULE,
  );
  // Since the last report on an earlier day, never under a day: regenerating reads the same span.
  const previous = (yield* reportDays()).find((day) => day < localDate(now));
  const since =
    previous === undefined ? null : ((yield* readReport(previous))?.generatedAt ?? null);
  const start = Math.min(windowStart(now, since).getTime(), now.getTime() - DAY_MS);
  const facts = yield* Today.fetchFacts(
    paths.insightWork,
    localIso(new Date(start)),
    localIso(now),
  );

  running = {
    phase: "writing",
    startedAt: running?.startedAt ?? new Date(startedAt).toISOString(),
    date,
  };
  const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const dayEnd = new Date(dayStart.getTime() + DAY_MS);
  const calendar = yield* Today.meetings(dayStart.toISOString(), dayEnd.toISOString());
  const store = yield* Today.readStore();
  const computed = compute({ todos: store.todos, meetings: calendar.meetings, now });
  const goals = yield* Today.goalsText();
  const reply = yield* Effect.promise(() =>
    LarkAgent.run(["-C", paths.insightWork, "-p", "-", "--output-format", "json"], {
      timeoutMs: WRITE_TIMEOUT_MS,
      input: insightPrompt({
        facts,
        goals,
        meetings: calendar.meetings,
        computed,
        now,
      }),
      cwd: paths.insightWork,
    }),
  );
  const replyText = LarkAgent.replyText(reply.stdout);
  yield* Today.writeText(path.join(paths.insightWork, "reply.txt"), replyText);
  const parsed = parseInsightReply(replyText);
  if (parsed === null) {
    return yield* new VibeBossError({
      detail: reply.timedOut ? "写报告超时" : "Doubao Work 的回复里没有报告",
    });
  }
  const report = buildInsight({
    reply: parsed,
    facts,
    todos: store.todos,
    meetings: calendar.meetings.length,
    computed,
    now,
    durationMs: Date.now() - startedAt,
  });
  yield* Today.writeText(
    path.join(paths.insights, `${report.date}.json`),
    `${encodeInsight(report)}\n`,
  );
});

/** Starts writing a day's report (today when null) in the background; fails when the agent cannot run. */
export const startInsight = Effect.fn("TodayInsight.startInsight")(function* (
  asked: string | null,
) {
  const today = localDate(new Date());
  const date = asked ?? today;
  if (!DATE.test(date) || localDate(new Date(`${date}T00:00:00`)) !== date || date > today) {
    return yield* new VibeBossError({ detail: "只能生成今天或以前的报告" });
  }
  if (running !== null) return yield* insights(date);
  // Claimed before the checks below yield, so two clicks cannot start two runs; any failure or
  // interruption before the run is forked hands the claim back.
  const claim = { phase: "fetching" as const, startedAt: new Date().toISOString(), date };
  running = claim;
  yield* Effect.gen(function* () {
    const blocked = !(yield* Today.providerAdded)
      ? "先在「智能体提供方」里添加 Doubao Work"
      : !LarkAgent.installed()
        ? "这台电脑没有安装 Doubao Work"
        : !(yield* Effect.promise(() => LarkAgent.signedIn(true)))
          ? "Doubao Work 未登录"
          : null;
    if (blocked !== null) return yield* new VibeBossError({ detail: blocked });
    if (date === today) {
      yield* Today.modifyStore((store) => ({
        ...store,
        insightTriedAt: claim.startedAt,
        insightError: null,
      }));
    } else {
      // A day that failed while it was today keeps that error in the store; retrying clears it.
      yield* Today.modifyStore((store) =>
        store.insightTriedAt !== undefined && localDate(new Date(store.insightTriedAt)) === date
          ? { ...store, insightError: null }
          : store,
      );
    }
    pastErrors.delete(date);
    const context = yield* Effect.context<
      | FileSystem.FileSystem
      | Path.Path
      | ServerConfig.ServerConfig
      | ServerSettings.ServerSettingsService
    >();
    yield* writeReport(date).pipe(
      Effect.catchCause((cause) =>
        Effect.gen(function* () {
          const reason = cause.reasons.find((item) => item._tag === "Fail");
          const detail =
            reason !== undefined && reason._tag === "Fail" && isVibeBossError(reason.error)
              ? reason.error.detail
              : "生成失败";
          if (date === today) {
            yield* Today.modifyStore((latest) => ({ ...latest, insightError: detail }));
          } else {
            pastErrors.set(date, detail);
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
        if (Exit.isFailure(exit) && running === claim) running = null;
      }),
    ),
  );
  return yield* insights(date);
});

/** Whether the scheduled report is due: Today is in use, its time passed, and none ran since. */
export const insightDue = Effect.fn("TodayInsight.insightDue")(function* () {
  if (running !== null || !LarkAgent.installed() || !(yield* Today.providerAdded)) return false;
  if ((yield* Today.readText((yield* Today.files).store)) === null) return false;
  const now = new Date();
  const store = yield* Today.readStore();
  const at = scheduledAt(store.insightSchedule ?? DEFAULT_INSIGHT_SCHEDULE, now);
  if (at === null || now < at) return false;
  if ((yield* reportDays()).includes(localDate(now))) return false;
  const tried = store.insightTriedAt === undefined ? 0 : Date.parse(store.insightTriedAt);
  if (tried >= at.getTime()) return false;
  return yield* Effect.promise(() => LarkAgent.signedIn(true));
});
