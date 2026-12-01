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
  return {
    days,
    report: day === null ? null : yield* readReport(day),
    schedule: store.insightSchedule ?? DEFAULT_INSIGHT_SCHEDULE,
    running,
    lastError: store.insightError ?? null,
  } satisfies VibeBossTodayInsights;
});

export const setSchedule = Effect.fn("TodayInsight.setSchedule")(function* (
  schedule: VibeBossTodayInsightSchedule,
) {
  if (!/^\d{2}:\d{2}$/.test(schedule.time)) {
    return yield* new VibeBossError({ detail: "时间格式不对" });
  }
  const store = yield* Today.readStore();
  yield* Today.writeStore({ ...store, insightSchedule: schedule });
  return yield* insights(null);
});

const writeReport = Effect.fn("TodayInsight.writeReport")(function* () {
  const startedAt = Date.now();
  const paths = yield* Today.files;
  const path = yield* Path.Path;
  const now = new Date();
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

/** Starts writing today's report in the background; fails when the agent cannot run. */
export const startInsight = Effect.fn("TodayInsight.startInsight")(function* () {
  if (running !== null) return yield* insights(null);
  if (!(yield* Today.providerAdded)) {
    return yield* new VibeBossError({ detail: "先在「智能体提供方」里添加 Doubao Work" });
  }
  if (!LarkAgent.installed()) {
    return yield* new VibeBossError({ detail: "这台电脑没有安装 Doubao Work" });
  }
  if (!(yield* Effect.promise(() => LarkAgent.signedIn(true)))) {
    return yield* new VibeBossError({ detail: "Doubao Work 未登录" });
  }
  running = { phase: "fetching", startedAt: new Date().toISOString() };
  const store = yield* Today.readStore();
  yield* Today.writeStore({ ...store, insightTriedAt: running.startedAt, insightError: null });
  const context = yield* Effect.context<
    | FileSystem.FileSystem
    | Path.Path
    | ServerConfig.ServerConfig
    | ServerSettings.ServerSettingsService
  >();
  yield* writeReport().pipe(
    Effect.catchCause((cause) =>
      Effect.gen(function* () {
        const reason = cause.reasons.find((item) => item._tag === "Fail");
        const detail =
          reason !== undefined && reason._tag === "Fail" && isVibeBossError(reason.error)
            ? reason.error.detail
            : "生成失败";
        const latest = yield* Today.readStore();
        yield* Today.writeStore({ ...latest, insightError: detail });
        yield* Effect.logWarning("today insight failed", { cause });
      }).pipe(Effect.ignore),
    ),
    Effect.ensuring(Effect.sync(() => (running = null))),
    Effect.provideContext(context),
    Effect.forkDetach,
  );
  return yield* insights(null);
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
