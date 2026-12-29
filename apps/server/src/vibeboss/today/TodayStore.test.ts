import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { VibeBossTodayTodo } from "@t3tools/contracts/vibebossToday";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as TestClock from "effect/testing/TestClock";
import { onTestFinished, vi } from "vite-plus/test";
import * as ServerConfig from "../../config.ts";
import * as ProcessRunner from "../../processRunner.ts";
import * as Settings from "../../serverSettings.ts";
import * as Agent from "./LarkAgent.ts";
import * as Mac from "./MacCalendar.ts";
import * as Today from "./Today.ts";
import * as Insight from "./TodayInsight.ts";
import * as Messages from "./TodayMessages.ts";
import * as TodayWake from "./TodayWake.ts";

const oldTodo: VibeBossTodayTodo = {
  id: "old",
  title: "原待办",
  project: "项目",
  tier: "mid",
  due: null,
  people: [],
  done: false,
  createdAt: "2026-11-30",
  source: "lark",
  why: "",
  background: "",
  asks: [],
  waiting: "",
  chat: "",
  messages: [],
};

it.effect("reads old store data and retains progress counts across concurrent writes", () =>
  Effect.gen(function* () {
    const paths = yield* Today.files;
    const empty = yield* Today.readStore();
    const lastRun = { at: "2026-12-01", added: 2, messages: 3, gaps: [], error: null };
    yield* Today.writeText(paths.store, JSON.stringify({ ...empty, todos: [oldTodo], lastRun }));
    assert.deepStrictEqual((yield* Today.readStore()).lastRun, lastRun);
    yield* Effect.all(
      [
        Today.modifyStore((store) => ({ ...store, lastRun: { ...lastRun, updated: 1 } })),
        Today.modifyStore((store) => ({ ...store, projects: ["新项目"] })),
      ],
      { concurrency: "unbounded" },
    );
    const saved = yield* Today.readStore();
    assert.deepStrictEqual(saved.todos, [oldTodo]);
    assert.strictEqual(saved.lastRun?.updated, 1);
    assert.deepStrictEqual(saved.projects, ["新项目"]);
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        ServerConfig.layerTest(".", { prefix: "vb-today-test-" }).pipe(
          Layer.provide(NodeServices.layer),
        ),
      ),
    ),
  ),
);

it.effect(
  "keeps the previous complete store and archive visible to readers holding the old file",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const paths = yield* Today.files;
      yield* Today.touch();
      yield* Today.writeText(paths.archive, "[]");
      for (const file of [paths.store, paths.archive]) yield* fs.link(file, file + ".reader");
      const previous = yield* fs.readFileString(paths.store);
      yield* Today.modifyStore((store) => ({
        ...store,
        projects: ["new"],
        todos: [{ ...oldTodo, done: true, doneAt: "2000-01-01" }],
      }));
      assert.strictEqual(yield* fs.readFileString(paths.store + ".reader"), previous);
      assert.strictEqual(yield* fs.readFileString(paths.archive + ".reader"), "[]");
      assert.deepStrictEqual((yield* Today.readStore()).projects, ["new"]);
      assert.include(yield* fs.readFileString(paths.archive), oldTodo.title);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          ServerConfig.layerTest(".", { prefix: "vb-today-atomic-" }).pipe(
            Layer.provide(NodeServices.layer),
          ),
        ),
      ),
    ),
);

const fullWake =
  "Current System Capabilities are: CPU Graphics Audio Network \nCurrent Power State: 4";
const processOutput = (stdout: string): ProcessRunner.ProcessRunOutput => ({
  stdout,
  code: ChildProcessSpawner.ExitCode(0),
  stderr: "",
  timedOut: false,
  stdoutTruncated: false,
  stderrTruncated: false,
  stdoutInvalidUtf8: false,
  stderrInvalidUtf8: false,
});
const wakeProbe = (power: string, displays: string) =>
  ({
    run: ({ command }) =>
      Effect.succeed(processOutput(command === "/usr/bin/pmset" ? power : displays)),
  }) satisfies ProcessRunner.ProcessRunner["Service"];

const makeInsightLayers = (automatic = false) =>
  Layer.mergeAll(
    NodeServices.layer,
    ServerConfig.layerTest(".", { prefix: "vb-today-insight-" }).pipe(
      Layer.provide(NodeServices.layer),
    ),
    Layer.succeed(HostProcess.Platform, "darwin"),
    Layer.succeed(ProcessRunner.ProcessRunner, wakeProbe(fullWake, "1 1")),
    Settings.layerTest({
      ...(automatic
        ? { vibebossAgentDiscovery: { doubao: ProviderInstanceId.make("doubao") } }
        : {}),
      providerInstances: {
        [ProviderInstanceId.make("doubao")]: {
          driver: "acpRegistry",
          enabled: true,
          config: { source: "local", commandPath: "doubao" },
        },
      },
    }),
  );

const insightLayers = makeInsightLayers();
const clock = (now: string) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  onTestFinished(() => {
    vi.useRealTimers();
  });
};
const daily = { enabled: true, days: "daily", time: "20:00" } as const;

it.effect("keeps both schedules off for discovered Doubao until each is saved", () =>
  Effect.gen(function* () {
    clock("2026-12-14T20:15:00");
    using _installed = vi.spyOn(Agent, "installed").mockReturnValue(true);
    using auth = vi.spyOn(Agent, "signedIn").mockResolvedValue(true);
    yield* Today.touch();
    assert.isFalse((yield* Today.getStateSnapshot()).schedule.enabled);
    assert.isFalse((yield* Insight.insights(null)).schedule.enabled);
    assert.isFalse(yield* Today.extractDue());
    assert.isNull(yield* Insight.insightDue());
    assert.strictEqual(auth.mock.calls.length, 0);
    yield* Insight.setSchedule(daily);
    assert.strictEqual(yield* Insight.insightDue(), "2026-12-14");
    assert.isFalse(yield* Today.extractDue());
    yield* Today.modifyStore((store) => ({
      ...store,
      extractSchedule: { enabled: true, days: "daily", times: ["08:30"] },
    }));
    assert.isTrue((yield* Today.getStateSnapshot()).schedule.enabled);
    assert.isTrue(yield* Today.extractDue());
  }).pipe(Effect.provide(makeInsightLayers(true))),
);

it.effect("lists unfinished reports and ignores legacy manual timestamps when scheduling", () =>
  Effect.gen(function* () {
    using _installed = vi.spyOn(Agent, "installed").mockReturnValue(true);
    const files = yield* Today.files;
    const path = yield* Path.Path;
    const today = "2026-01-03",
      yesterday = "2026-01-02";
    clock(today + "T20:01:00");
    for (const date of [yesterday, today, "2026-99-99"]) {
      yield* Today.writeText(path.join(files.insightWork, date, "progress.json"), "{");
    }
    const legacy = {
      ...(yield* Today.readStore()),
      insightSchedule: daily,
      insightEnabledSince: undefined,
      insightTriedAt: today + "T20:00:00",
    };
    yield* Today.writeText(files.store, JSON.stringify(legacy));
    const result = yield* Insight.insights(null);
    assert.deepStrictEqual(result.pendingDays, [today, yesterday]);
    assert.deepStrictEqual(result.days, []);
    assert.isNull(result.report);
    assert.strictEqual(yield* Insight.insightDue(), today);
    yield* Today.modifyStore((store) => ({
      ...store,
      insightAutoAttempts: { [today]: { count: 1, lastAt: legacy.insightTriedAt } },
    }));
    assert.strictEqual(yield* Insight.insightDue(), yesterday);
  }).pipe(Effect.provide(insightLayers)),
);

it.effect(
  "skips pre-activation reports, DarkWake, sleeping displays and signed-out starts without spending attempts",
  () =>
    Effect.gen(function* () {
      clock("2026-12-14T08:00:00");
      using _installed = vi.spyOn(Agent, "installed").mockReturnValue(true);
      using _auth = vi.spyOn(Agent, "signedIn").mockResolvedValue(false);
      assert.isNull(yield* Insight.insightDue());
      yield* Today.touch();
      assert.isNull(yield* Insight.insightDue());
      vi.setSystemTime("2026-12-15T08:00:00");
      yield* Today.touch();
      const due = (power: string, displays: string) =>
        Insight.insightDue().pipe(
          Effect.provideService(ProcessRunner.ProcessRunner, wakeProbe(power, displays)),
        );
      assert.isNull(yield* due("Current System Capabilities are: CPU Network", "1 1"));
      assert.isNull(yield* due(fullWake, "2 0"));
      assert.strictEqual(yield* due(fullWake, "2 1"), "2026-12-14");
      assert.strictEqual(yield* due("unknown", "unknown"), "2026-12-14");
      assert.isNull(yield* Insight.launchInsight("2026-12-14", "auto"));
      assert.isUndefined((yield* Today.readStore()).insightAutoAttempts);
      assert.strictEqual(yield* Insight.insightDue(), "2026-12-14");
    }).pipe(Effect.provide(insightLayers)),
);

it.effect("fails open outside macOS, on probe errors and at the shared 800ms deadline", () =>
  Effect.gen(function* () {
    const probe = (run: ProcessRunner.ProcessRunner["Service"]["run"]) =>
      TodayWake.isAwake().pipe(Effect.provideService(ProcessRunner.ProcessRunner, { run }));
    assert.isTrue(
      yield* probe(() => Effect.die("unexpected probe")).pipe(
        Effect.provideService(HostProcess.Platform, "linux"),
      ),
    );
    assert.isTrue(
      yield* probe(({ command }) =>
        Effect.fail(
          new ProcessRunner.ProcessSpawnError({ command, argumentCount: 0, cause: "unavailable" }),
        ),
      ),
    );
    const check = yield* probe(({ command }) =>
      Effect.succeed(processOutput(command === "/usr/bin/pmset" ? fullWake : "1 0")).pipe(
        Effect.delay("500 millis"),
      ),
    ).pipe(Effect.forkChild);
    yield* TestClock.adjust("800 millis");
    assert.isTrue(yield* Fiber.join(check));
  }).pipe(Effect.provideService(HostProcess.Platform, "darwin")),
);

it.effect("returns at 800ms while the interrupted wake probe finishes slow cleanup once", () =>
  Effect.gen(function* () {
    let cleanups = 0;
    const spawner = ChildProcessSpawner.make(() =>
      Effect.gen(function* () {
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            cleanups++;
          }).pipe(Effect.delay("500 millis")),
        );
        return yield* Effect.never;
      }),
    );
    const check = yield* TodayWake.isAwake().pipe(
      Effect.provide(ProcessRunner.layer),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(HostProcess.Platform, "darwin"),
      Effect.forkChild,
    );
    yield* TestClock.adjust("800 millis");
    const atDeadline = { returned: check.pollUnsafe() !== undefined, cleanups };
    yield* TestClock.adjust("500 millis");
    assert.isTrue(yield* Fiber.join(check));
    assert.strictEqual(cleanups, 1);
    assert.deepStrictEqual(atDeadline, { returned: true, cleanups: 0 });
  }),
);

const timeout: Agent.RunResult = { code: 1, timedOut: true, stderr: "", stdout: "" };
const reply = (result: string): Agent.RunResult => ({
  code: 0,
  timedOut: false,
  stderr: "",
  stdout: JSON.stringify({ result }),
});

it.effect("switching from daily to workdays cannot restart an exhausted Friday", () =>
  Effect.gen(function* () {
    clock("2026-12-11T20:01:00");
    using _installed = vi.spyOn(Agent, "installed").mockReturnValue(true);
    using _auth = vi.spyOn(Agent, "signedIn").mockResolvedValue(true);
    using cli = vi.spyOn(Agent, "run").mockResolvedValue(timeout);
    yield* Insight.setSchedule(daily);
    const starts: string[] = [];
    for (const time of [
      "2026-12-11T20:01",
      "2026-12-11T20:41",
      "2026-12-11T21:21",
      "2026-12-12T20:01",
      "2026-12-13T20:01",
      "2026-12-13T20:13",
      "2026-12-13T20:25",
      "2026-12-13T20:37",
      "2026-12-14T08:01",
    ]) {
      vi.setSystemTime(time);
      if (time === "2026-12-13T20:13") yield* Insight.setSchedule({ ...daily, days: "workdays" });
      const date = yield* Insight.insightDue();
      if (date === null) continue;
      const run = yield* Insight.launchInsight(date, "auto");
      if (run !== null) {
        starts.push(date);
        yield* Fiber.join(run);
      }
    }
    assert.strictEqual(starts.filter((date) => date === "2026-12-11").length, 3);
    assert.strictEqual(cli.mock.calls.length, 5);
    assert.strictEqual((yield* Today.readStore()).insightAutoAttempts?.["2026-12-11"]?.count, 3);
  }).pipe(Effect.provide(insightLayers)),
);

it.effect("honors a disabled schedule saved while an automatic start reads published reports", () =>
  Effect.gen(function* () {
    clock("2026-12-17T20:01:00");
    using _installed = vi.spyOn(Agent, "installed").mockReturnValue(true);
    using _auth = vi.spyOn(Agent, "signedIn").mockResolvedValue(true);
    using cli = vi.spyOn(Agent, "run").mockResolvedValue(timeout);
    yield* Insight.setSchedule(daily);
    const date = yield* Insight.insightDue();
    assert.strictEqual(date, "2026-12-17");
    const fs = yield* FileSystem.FileSystem;
    const dir = (yield* Today.files).insights;
    const reading = yield* Deferred.make<void>();
    const resume = yield* Deferred.make<void>();
    const paused = FileSystem.make({
      ...fs,
      readDirectory: (path, options) =>
        path === dir
          ? Deferred.succeed(reading, undefined).pipe(
              Effect.andThen(Deferred.await(resume)),
              Effect.andThen(fs.readDirectory(path, options)),
            )
          : fs.readDirectory(path, options),
    });
    const pending = yield* Insight.launchInsight(date!, "auto").pipe(
      Effect.provideService(FileSystem.FileSystem, paused),
      Effect.forkChild,
    );
    yield* Deferred.await(reading);
    yield* Insight.setSchedule({ ...daily, enabled: false });
    yield* Deferred.succeed(resume, undefined);
    const run = yield* Fiber.join(pending);
    if (run !== null) yield* Fiber.join(run);
    const store = yield* Today.readStore();
    assert.deepStrictEqual(
      {
        enabled: store.insightSchedule?.enabled,
        launched: run !== null,
        calls: cli.mock.calls.length,
        attempts: store.insightAutoAttempts,
      },
      { enabled: false, launched: false, calls: 0, attempts: undefined },
    );
    assert.isNull((yield* Insight.insights(date)).running);
  }).pipe(Effect.provide(insightLayers)),
);

it.effect(
  "persists a long failure under the original report date and waits from its finish across midnight",
  () =>
    Effect.gen(function* () {
      const date = "2026-12-14";
      clock(date + "T23:50:00");
      using _installed = vi.spyOn(Agent, "installed").mockReturnValue(true);
      using _auth = vi.spyOn(Agent, "signedIn").mockResolvedValue(true);
      const pending = Promise.withResolvers<Agent.RunResult>();
      using cli = vi
        .spyOn(Agent, "run")
        .mockReturnValueOnce(pending.promise)
        .mockResolvedValue(timeout);
      yield* Today.modifyStore((s) => ({ ...s, insightSchedule: daily }));
      const first = yield* Insight.launchInsight(date, "auto");
      assert.isNotNull(first);
      const paths = yield* Today.files;
      const started = (yield* Today.readStore()).insightAutoAttempts?.[date];
      assert.strictEqual(started?.count, 1);
      assert.strictEqual(started?.lastAt, vi.getMockedSystemTime()!.toISOString());
      vi.setSystemTime("2026-12-15T00:25:00");
      pending.resolve(timeout);
      yield* Fiber.join(first!);
      // Simulate a restart with only the persisted store in a fresh state directory.
      const saved = yield* (yield* FileSystem.FileSystem).readFileString(paths.store);
      yield* Effect.gen(function* () {
        yield* Today.writeText((yield* Today.files).store, saved);
        assert.deepStrictEqual((yield* Today.readStore()).insightAutoAttempts, {
          [date]: { count: 1, lastAt: vi.getMockedSystemTime()!.toISOString() },
        });
        assert.isNotNull((yield* Insight.insights(date)).lastError);
        assert.isNull((yield* Insight.insights("2026-12-15")).lastError);
        vi.setSystemTime("2026-12-15T00:54:59");
        assert.isNull(yield* Insight.insightDue());
        vi.setSystemTime("2026-12-15T00:55:00");
        assert.strictEqual(yield* Insight.insightDue(), date);
        const second = yield* Insight.launchInsight(date, "auto");
        yield* Fiber.join(second!);
        assert.strictEqual((yield* Today.readStore()).insightAutoAttempts?.[date]?.count, 2);
        assert.isNotNull((yield* Insight.insights(date)).lastError);
        assert.isNull((yield* Insight.insights("2026-12-15")).lastError);
        assert.strictEqual(cli.mock.calls.length, 2);
      }).pipe(Effect.provide(ServerConfig.layerTest(".", { prefix: "vb-today-restart-" })));
    }).pipe(Effect.provide(insightLayers)),
);

it.effect(
  "a manual start wins a race and a stale automatic candidate cannot overwrite its report",
  () =>
    Effect.gen(function* () {
      const date = "2026-12-16";
      clock(date + "T20:00:00");
      using _installed = vi.spyOn(Agent, "installed").mockReturnValue(true);
      using _auth = vi.spyOn(Agent, "signedIn").mockResolvedValue(true);
      using _calendar = vi.spyOn(Mac, "events").mockResolvedValue({ status: "unavailable" });
      using _connected = vi.spyOn(Mac, "connected").mockResolvedValue(false);
      using _sync = vi
        .spyOn(Messages, "sync")
        .mockImplementation((_root, start, end) =>
          Effect.succeed({ start, end, messages: [], gaps: [] }),
        );
      const pending = Promise.withResolvers<Agent.RunResult>();
      using cli = vi.spyOn(Agent, "run").mockReturnValue(pending.promise);
      yield* Today.modifyStore((s) => ({ ...s, insightSchedule: daily }));
      const candidate = yield* Insight.insightDue();
      assert.strictEqual(candidate, date);
      const manual = yield* Insight.launchInsight(date, "manual");
      assert.isNull(yield* Insight.launchInsight(candidate!, "auto"));
      pending.resolve(reply('{"lead":"手动写的"}'));
      yield* Fiber.join(manual!);
      assert.isNull(yield* Insight.launchInsight(candidate!, "auto"));
      assert.isNull(yield* Insight.insightDue());
      assert.strictEqual((yield* Insight.insights(date)).report?.lead, "手动写的");
      assert.isUndefined((yield* Today.readStore()).insightAutoAttempts);
      assert.strictEqual(cli.mock.calls.length, 1);
    }).pipe(Effect.provide(insightLayers)),
);

it.effect(
  "resumes a failed batch on backfill without re-fetching or repeating its completed picks",
  () =>
    Effect.gen(function* () {
      const date = "2026-12-17";
      clock(date + "T20:00:00");
      const originalTime = vi.getMockedSystemTime()!.toISOString();
      using _installed = vi.spyOn(Agent, "installed").mockReturnValue(true);
      using _auth = vi.spyOn(Agent, "signedIn").mockResolvedValue(true);
      using _calendar = vi.spyOn(Mac, "events").mockResolvedValue({ status: "unavailable" });
      using _connected = vi.spyOn(Mac, "connected").mockResolvedValue(false);
      using sync = vi.spyOn(Messages, "sync").mockImplementation((_root, start, end) =>
        Effect.succeed({
          start,
          end,
          gaps: [],
          messages: [
            {
              id: "om_1",
              chat: "组",
              chatId: "oc_1",
              chatType: "group",
              sender: "同事",
              senderType: "user",
              at: "2026-12-17 19:00",
              text: "确认",
              link: "",
            },
          ],
        }),
      );
      using cli = vi
        .spyOn(Agent, "run")
        .mockResolvedValueOnce({
          ...timeout,
          timedOut: false,
          stdout: '{"error":{"code":"message_too_long"}}',
        })
        .mockResolvedValueOnce(reply('[{"messageId":"M1","note":"需确认"}]'))
        .mockResolvedValueOnce(timeout)
        .mockResolvedValue(reply('{"lead":"已续写"}'));
      yield* Today.modifyStore((s) => ({ ...s, insightSchedule: daily }));
      const failed = yield* Insight.launchInsight(date, "auto");
      yield* Fiber.join(failed!);
      assert.deepStrictEqual((yield* Insight.insights(date)).pendingDays, [date]);
      vi.setSystemTime("2026-12-18T08:00:00");
      assert.strictEqual(yield* Insight.insightDue(), date);
      const resumed = yield* Insight.launchInsight(date, "auto");
      yield* Fiber.join(resumed!);
      const result = yield* Insight.insights(date);
      assert.strictEqual(result.report?.lead, "已续写");
      assert.strictEqual(result.report?.generatedAt, originalTime);
      assert.isNull(result.lastError);
      assert.deepStrictEqual(result.pendingDays, []);
      assert.strictEqual(sync.mock.calls.length, 1);
      assert.strictEqual(cli.mock.calls.length, 4);
    }).pipe(Effect.provide(insightLayers)),
);
