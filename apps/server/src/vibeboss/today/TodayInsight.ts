// VibeBoss: the daily work insight on the Today page. On workdays the Lark agent reads the last
// day's chats with the fixed fetch script, then writes a short brief from them plus today's
// meetings and open to-dos. One file per day, kept so earlier days can be looked back at.
// @effect-diagnostics globalDate:off globalDateInEffect:off - the insight is about the machine's local day.
import {
  VibeBossError,
  VibeBossTodayInsight,
  type VibeBossTodayInsights,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import type * as ServerConfig from "../../config.ts";
import type * as ServerSettings from "../../serverSettings.ts";
import * as LarkAgent from "./LarkAgent.ts";
import { LARK_FETCH_SCRIPT } from "./LarkFetchScript.ts";
import * as Today from "./Today.ts";
import {
  attended,
  buildInsight,
  insightDue,
  insightPrompt,
  insightWindowStart,
  openTodos,
} from "./TodayInsightLogic.ts";
import { type Facts, localDate, localIso } from "./TodayLogic.ts";

const DAILY_AT = "09:00";
const FETCH_TIMEOUT_MS = 8 * 60_000;
const WRITE_TIMEOUT_MS = 8 * 60_000;
const DAYS_LISTED = 30;

const decodeInsight = Schema.decodeUnknownOption(Schema.fromJsonString(VibeBossTodayInsight));
const encodeInsight = Schema.encodeSync(Schema.fromJsonString(VibeBossTodayInsight));
const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const isVibeBossError = Schema.is(VibeBossError);

let running = false;
/** Why the last attempt failed, and for which day, so the daily round does not retry all day. */
let failed: { readonly date: string; readonly detail: string } | null = null;

const fail = (detail: string) => (cause: unknown) => new VibeBossError({ detail, cause });

const readInsight = Effect.fn("TodayInsight.readInsight")(function* (date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = path.join((yield* Today.files).insights, `${date}.json`);
  const raw = yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => null));
  if (raw === null) return null;
  const decoded = decodeInsight(raw);
  return decoded._tag === "Some" ? decoded.value : null;
});

const listDates = Effect.fn("TodayInsight.listDates")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const names = yield* fs
    .readDirectory((yield* Today.files).insights)
    .pipe(Effect.orElseSucceed((): Array<string> => []));
  return names
    .map((name) => name.match(/^(\d{4}-\d{2}-\d{2})\.json$/)?.[1])
    .filter((date): date is string => date !== undefined)
    .toSorted((a, b) => b.localeCompare(a))
    .slice(0, DAYS_LISTED);
});

/** The insight for `date` (today when null), with the days that have one. */
export const getState = Effect.fn("TodayInsight.getState")(function* (date: string | null) {
  const today = localDate(new Date());
  return {
    today,
    dates: yield* listDates(),
    insight: yield* readInsight(date ?? today),
    running,
    error: failed !== null && failed.date === today ? failed.detail : null,
    dailyAt: DAILY_AT,
  } satisfies VibeBossTodayInsights;
});

const generate = Effect.fn("TodayInsight.generate")(function* () {
  const paths = yield* Today.files;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const now = new Date();
  const work = paths.insightWork;
  const factsFile = path.join(work, "facts.json");
  yield* fs
    .makeDirectory(work, { recursive: true })
    .pipe(
      Effect.andThen(fs.writeFileString(path.join(work, "fetch.py"), LARK_FETCH_SCRIPT)),
      Effect.mapError(fail("准备读取飞书失败")),
    );
  yield* fs.remove(factsFile).pipe(Effect.ignore);

  const fetch = yield* Effect.promise(() =>
    LarkAgent.run(
      [
        "-C",
        work,
        "-p",
        `在当前目录运行这条命令，不要做任何别的事，运行完只回复它输出的最后一行：python3 fetch.py '${localIso(insightWindowStart(now))}' '${localIso(now)}'`,
        "--output-format",
        "json",
      ],
      { timeoutMs: FETCH_TIMEOUT_MS, cwd: work },
    ),
  );
  const rawFacts = yield* fs.readFileString(factsFile).pipe(Effect.orElseSucceed(() => null));
  if (rawFacts === null) {
    const why = fetch.timedOut
      ? "读取飞书超时"
      : LarkAgent.replyText(fetch.stdout) || "Doubao Work 没有运行取数脚本";
    return yield* new VibeBossError({ detail: why.slice(0, 200) });
  }
  const facts = (yield* decodeJson(rawFacts).pipe(
    Effect.mapError(fail("取到的飞书消息格式不对")),
  )) as Facts;

  const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const dayEnd = new Date(dayStart.getTime() + 86_400_000);
  const calendar = yield* Today.meetings(dayStart.toISOString(), dayEnd.toISOString());
  const state = yield* Today.getState();
  const input = {
    now,
    goals: state.goals,
    facts,
    todos: openTodos(state.todos),
    meetings: attended(calendar.meetings),
  };
  const written = yield* Effect.promise(() =>
    LarkAgent.run(["-C", work, "-p", "-", "--output-format", "json"], {
      timeoutMs: WRITE_TIMEOUT_MS,
      input: insightPrompt(input),
      cwd: work,
    }),
  );
  const insight = buildInsight(LarkAgent.replyText(written.stdout), input);
  if (insight === null) {
    return yield* new VibeBossError({
      detail: written.timedOut ? "生成工作洞察超时" : "Doubao Work 的回复里没有工作洞察",
    });
  }
  yield* fs
    .makeDirectory(paths.insights, { recursive: true })
    .pipe(
      Effect.andThen(
        fs.writeFileString(
          path.join(paths.insights, `${insight.date}.json`),
          `${encodeInsight(insight)}\n`,
        ),
      ),
      Effect.mapError(fail("保存工作洞察失败")),
    );
});

/** Starts writing today's insight in the background; fails when the agent is not ready. */
export const startGenerate = Effect.fn("TodayInsight.startGenerate")(function* () {
  if (running) return yield* getState(null);
  if (!(yield* Today.providerAdded)) {
    return yield* new VibeBossError({ detail: "先在「智能体提供方」里添加 Doubao Work" });
  }
  if (!LarkAgent.installed()) {
    return yield* new VibeBossError({ detail: "这台电脑没有安装 Doubao Work" });
  }
  if (!(yield* Effect.promise(() => LarkAgent.signedIn(true)))) {
    return yield* new VibeBossError({ detail: "Doubao Work 未登录" });
  }
  running = true;
  failed = null;
  const context = yield* Effect.context<
    | FileSystem.FileSystem
    | Path.Path
    | ServerConfig.ServerConfig
    | ServerSettings.ServerSettingsService
  >();
  yield* generate().pipe(
    Effect.catchCause((cause) =>
      Effect.gen(function* () {
        const reason = cause.reasons.find((item) => item._tag === "Fail");
        failed = {
          date: localDate(new Date()),
          detail:
            reason !== undefined && reason._tag === "Fail" && isVibeBossError(reason.error)
              ? reason.error.detail
              : "生成失败",
        };
        yield* Effect.logWarning("today insight failed", { cause });
      }),
    ),
    Effect.ensuring(Effect.sync(() => (running = false))),
    Effect.provideContext(context),
    Effect.forkDetach,
  );
  return yield* getState(null);
});

/**
 * Whether today's insight is due: a workday past the daily time, Today is in use, nothing written
 * or tried yet today, and the agent is signed in.
 */
export const generateDue = Effect.fn("TodayInsight.generateDue")(function* () {
  const now = new Date();
  const today = localDate(now);
  if (running || failed?.date === today || !insightDue(now, DAILY_AT)) return false;
  if (!LarkAgent.installed() || !(yield* Today.providerAdded)) return false;
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Today.files;
  if (!(yield* fs.exists(paths.store).pipe(Effect.orElseSucceed(() => false)))) return false;
  if ((yield* readInsight(today)) !== null) return false;
  return yield* Effect.promise(() => LarkAgent.signedIn(true));
});
