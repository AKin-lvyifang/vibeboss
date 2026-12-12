// oxlint-disable effecttsgo/global-date, effecttsgo/global-date-in-effect -- freeze the host's local notification day.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { type VibeBossTodayTodo } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { onTestFinished, vi } from "vite-plus/test";
import * as Config from "../../config.ts";
import * as Settings from "../../serverSettings.ts";
import * as Lark from "./LarkAgent.ts";
import * as Mac from "./MacCalendar.ts";
import * as Today from "./Today.ts";
import * as Doubao from "./TodayDoubao.ts";

const layers = Layer.mergeAll(
  NodeServices.layer,
  Config.layerTest(".", { prefix: "today-window-sync-" }).pipe(Layer.provide(NodeServices.layer)),
  Settings.layerTest({}),
);
const ordinary: VibeBossTodayTodo = {
  id: "ordinary",
  title: "整理材料",
  project: "示例",
  tier: "mid",
  due: null,
  people: [],
  done: false,
  createdAt: "2026-12-01T04:00:00Z",
  source: "manual",
  why: "",
  background: "",
  asks: [],
  waiting: "",
  chat: "",
  messages: [],
};
const due = {
  ...ordinary,
  id: "due",
  tier: "hi" as const,
  due: { date: "2026-12-01", time: "12:00" },
};
const clock = () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const now = new Date(2026, 11, 9, 10);
  vi.setSystemTime(now);
  onTestFinished(() => {
    vi.useRealTimers();
  });
  return now;
};

it.effect(
  "publishes the same persisted revision to different windows for list-invisible, settings and extraction writes",
  () =>
    Effect.gen(function* () {
      clock();
      using _mac = vi.spyOn(Mac, "reminders").mockResolvedValue({ status: "denied" });
      using _login = vi.spyOn(Lark, "signedIn").mockResolvedValue(false);
      const paths = yield* Today.files;
      const legacy = { ...(yield* Today.readStore()), storeVersion: undefined, todos: [ordinary] };
      yield* Today.writeText(paths.store, JSON.stringify(legacy));
      const read = Today.getAttention;
      assert.equal((yield* read()).storeVersion, 0);
      yield* Today.touch();
      assert.equal((yield* read()).storeVersion, 0);
      const saved = yield* Today.update({ id: ordinary.id, patch: { done: true } });
      const other = yield* read();
      assert.deepEqual(other.attentionTodos, []);
      assert.equal(other.storeVersion, 1);
      assert.equal(saved.storeVersion, 1);
      yield* Today.modifyStore((s) => s);
      yield* Today.unsnooze(ordinary.id);
      assert.equal((yield* read()).storeVersion, 1);
      yield* Effect.all(
        [Today.setMeetingTier("设计评审", "hi"), Today.setMeetingTier("产品评审", "mid")],
        { concurrency: "unbounded" },
      );
      assert.equal((yield* read()).storeVersion, 3);
      using _cli = vi.spyOn(Doubao, "ask").mockImplementation((dir, stage, prompt) =>
        Effect.gen(function* () {
          assert.equal(stage, "fetch");
          const [, start, end] = prompt.match(/fetch.py '([^']+)' '([^']+)'/)!;
          yield* Today.writeText(
            dir + "/facts.json",
            JSON.stringify({ start, end, chats: [], messages: [], gaps: [] }),
          );
          return { text: "ok", error: null, tooLong: false, modelRejected: false };
        }),
      );
      yield* Today.extract();
      const after = yield* Today.getStateSnapshot();
      assert.isNull(after.lastRun?.error);
      assert.isAbove(after.storeVersion, 3);
      assert.equal((yield* read()).storeVersion, after.storeVersion);
      assert.equal((yield* Today.readStore()).storeVersion, after.storeVersion);
    }).pipe(Effect.provide(layers)),
);

it.effect(
  "reads a passive full snapshot without activating Today or probing the Mac, provider or sign-in",
  () =>
    Effect.gen(function* () {
      const now = clock();
      const fs = yield* FileSystem.FileSystem;
      const paths = yield* Today.files;
      using os = vi.spyOn(Mac, "reminders").mockResolvedValue({ status: "denied" });
      using events = vi.spyOn(Mac, "events").mockResolvedValue({ status: "ok", value: [] });
      using login = vi.spyOn(Lark, "signedIn").mockResolvedValue(true);
      using installed = vi.spyOn(Lark, "installed").mockReturnValue(true);
      const cold = yield* Today.getStateSnapshot();
      assert.isFalse(cold.runtimeStatusKnown);
      assert.deepEqual(cold.todos, []);
      assert.equal(cold.storeVersion, 0);
      assert.isFalse(yield* fs.exists(paths.dir));
      assert.deepEqual(
        [os.mock.calls.length, login.mock.calls.length, installed.mock.calls.length],
        [0, 0, 0],
      );
      yield* Today.modifyStore((s) => ({ ...s, todos: [due] }));
      const active = yield* Today.getState();
      assert.isTrue(active.runtimeStatusKnown);
      assert.equal(active.reminders, "denied");
      assert.isTrue(active.agent.signedIn);
      yield* Today.modifyStore((s) => ({
        ...s,
        todos: [
          {
            ...due,
            snoozeMode: "later",
            snoozedUntil: new Date(now.getTime() - 1_000).toISOString(),
          },
        ],
      }));
      const passive = yield* Today.getStateSnapshot();
      assert.isTrue(passive.runtimeStatusKnown);
      assert.deepEqual(passive.agent, active.agent);
      assert.equal(passive.reminders, active.reminders);
      assert.equal(passive.todos[0]?.id, due.id);
      assert.deepEqual(
        [
          os.mock.calls.length,
          login.mock.calls.length,
          installed.mock.calls.length,
          events.mock.calls.length,
        ],
        [1, 1, 1, 0],
      );
      events.mockResolvedValue({
        status: "ok",
        value: [
          {
            id: "meeting",
            title: "讨论",
            start: new Date(now.getTime() - 60_000).toISOString(),
            end: new Date(now.getTime() + 60_000).toISOString(),
            allDay: false,
            canceled: false,
            attendees: 1,
            calendar: "工作",
            organizer: "",
            url: "",
            notes: "",
            location: "",
          },
        ],
      });
      const attention = yield* Today.getAttention();
      const afterCalendar = yield* Today.getStateSnapshot();
      assert.deepEqual(afterCalendar.attentionTodos, attention.attentionTodos);
      assert.equal(afterCalendar.todos[0]?.snoozedUntil, attention.nextSnoozeAt);
      assert.equal(events.mock.calls.length, 1);
    }).pipe(Effect.provide(layers)),
);

it.effect(
  "claims system and HUD independently across concurrent clients, local days and the legacy system ledger",
  () =>
    Effect.gen(function* () {
      const now = clock();
      const day = "2026-12-09";
      // A pre-channel server already claimed the first item today.
      const todos = [
        { ...due, id: "a", remindedOn: day },
        { ...due, id: "b" },
        { ...due, id: "c" },
      ];
      yield* Today.modifyStore((s) => ({ ...s, todos, lastNotificationAt: now.toISOString() }));
      const initialVersion = (yield* Today.readStore()).storeVersion;
      assert.isNull((yield* Today.claimNotification()).todo);
      assert.equal((yield* Today.readStore()).storeVersion, initialVersion);
      const pair = (channel: "system" | "hud") =>
        Effect.all([Today.claimNotification(channel), Today.claimNotification(channel)], {
          concurrency: "unbounded",
        });
      const ids = (pair: readonly { todo: { todoId: string } | null }[]) =>
        pair.flatMap((r) => (r.todo ? [r.todo.todoId] : []));
      vi.setSystemTime(now.getTime() + 10 * 60_000);
      assert.deepEqual(ids(yield* pair("hud")), ["a"]);
      assert.equal((yield* Today.readStore()).todos[0]?.hudRemindedOn, day);
      assert.equal((yield* Today.readStore()).storeVersion, initialVersion + 1);
      vi.setSystemTime(now.getTime() + 30 * 60_000);
      assert.deepEqual(ids(yield* pair("system")), ["b"]);
      assert.isNull((yield* Today.claimNotification("hud")).todo);
      vi.setSystemTime(now.getTime() + 40 * 60_000);
      assert.deepEqual(ids(yield* pair("hud")), ["b"]);
      assert.isNull((yield* Today.claimNotification()).todo);
      vi.setSystemTime(now.getTime() + 60 * 60_000);
      assert.equal((yield* Today.claimNotification()).todo?.todoId, "c");
      assert.isNull((yield* Today.claimNotification("system")).todo);
      vi.setSystemTime(new Date(2026, 11, 10, 9));
      const [sys, hud] = yield* Effect.all([pair("system"), pair("hud")], {
        concurrency: "unbounded",
      });
      assert.deepEqual(ids(sys), ["a"]);
      assert.deepEqual(ids(hud), ["a"]);
    }).pipe(Effect.provide(layers)),
);

it.effect(
  "imports a new Mac reminder despite a concurrent meeting setting save, before any further active read",
  () =>
    Effect.gen(function* () {
      clock();
      const reminder = {
        id: "mac-new",
        title: "确认发票",
        list: "工作",
        notes: "",
        done: false,
      };
      using _login = vi.spyOn(Lark, "signedIn").mockResolvedValue(false);
      const started = Promise.withResolvers<void>();
      const response = Promise.withResolvers<Awaited<ReturnType<typeof Mac.reminders>>>();
      using mac = vi.spyOn(Mac, "reminders").mockImplementation(() => {
        started.resolve();
        return response.promise;
      });
      const reading = yield* Today.getState().pipe(Effect.forkChild);
      yield* Effect.promise(() => started.promise);
      yield* Today.setMeetingTier("设计评审", "hi");
      const afterSetting = yield* Today.readStore();
      response.resolve({ status: "ok", value: [reminder] });
      yield* Fiber.join(reading);

      const attention = yield* Today.getAttention();
      const snapshot = yield* Today.getStateSnapshot();
      assert.deepEqual(
        snapshot.todos.map((todo) => todo.reminderId),
        [reminder.id],
      );
      assert.deepEqual(attention.attentionTodos, []);
      assert.equal(attention.storeVersion, afterSetting.storeVersion + 1);
      assert.equal(snapshot.storeVersion, attention.storeVersion);
      assert.deepEqual((yield* Today.readStore()).meetingTiers, { 设计评审: "hi" });
      assert.equal(mac.mock.calls.length, 1);
    }).pipe(Effect.provide(layers)),
);

it.effect(
  "an older Mac read returning after a local completion cannot reopen the saved reminder",
  () =>
    Effect.gen(function* () {
      const now = clock();
      const reminder = { id: "mac-1", title: "联系供应商", list: "工作", notes: "", done: false };
      using login = vi.spyOn(Lark, "signedIn").mockResolvedValue(false);
      using mac = vi.spyOn(Mac, "reminders").mockResolvedValue({ status: "ok", value: [reminder] });
      using complete = vi
        .spyOn(Mac, "completeReminder")
        .mockResolvedValue({ status: "ok", value: { ok: true } });
      const initial = yield* Today.getState();
      const id = initial.todos[0]!.id;
      vi.setSystemTime(now.getTime() + 31_000);
      const started = Promise.withResolvers<void>();
      const stale = Promise.withResolvers<Awaited<ReturnType<typeof Mac.reminders>>>();
      mac.mockImplementationOnce(() => {
        started.resolve();
        return stale.promise;
      });
      const old = yield* Today.getState().pipe(Effect.forkChild);
      yield* Effect.promise(() => started.promise);
      const saved = yield* Today.update({ id, patch: { done: true } });
      assert.isTrue(saved.todos[0]!.done);
      assert.deepEqual(complete.mock.calls, [[reminder.id, true]]);
      stale.resolve({ status: "ok", value: [reminder] });
      yield* Fiber.join(old);
      const final = yield* Today.readStore();
      assert.isTrue(final.todos[0]!.done);
      assert.equal(final.storeVersion, saved.storeVersion);
      mac.mockResolvedValue({ status: "ok", value: [{ ...reminder, done: true }] });
      const refreshed = yield* Today.getState();
      assert.equal(mac.mock.calls.length, 3);
      assert.isTrue(refreshed.todos[0]!.done);
      assert.isAtLeast(login.mock.calls.length, 1);
    }).pipe(Effect.provide(layers)),
);

it.effect.each(["deletion", "completion", "rename"] as const)(
  "applies a Mac %s in the same read even when the reminder was claimed in flight",
  (change) =>
    Effect.gen(function* () {
      const now = clock();
      const reminder = {
        id: "mac-1",
        title: due.title,
        due: new Date(2026, 11, 1, 12).toISOString(),
        dueHasTime: true,
        list: "工作",
        notes: "",
        done: false,
      };
      yield* Today.modifyStore((store) => ({
        ...store,
        todos: [{ ...due, reminderId: reminder.id, source: "reminders" }],
        reminderSeen: { [reminder.id]: { title: reminder.title, due: "2026-12-01 12:00" } },
      }));
      using _login = vi.spyOn(Lark, "signedIn").mockResolvedValue(false);
      const started = Promise.withResolvers<void>();
      const response = Promise.withResolvers<Awaited<ReturnType<typeof Mac.reminders>>>();
      using mac = vi.spyOn(Mac, "reminders").mockImplementation(() => {
        started.resolve();
        return response.promise;
      });
      const reading = yield* Today.getState().pipe(Effect.forkChild);
      yield* Effect.promise(() => started.promise);
      const claimBoth = () =>
        Effect.all([Today.claimNotification("system"), Today.claimNotification("hud")], {
          concurrency: "unbounded",
        });
      const claimed = yield* claimBoth();
      assert.deepEqual(
        claimed.map((result) => result.todo?.todoId),
        [due.id, due.id],
      );
      const title = change === "rename" ? "确认供应商报价" : reminder.title;
      const done = change === "completion";
      response.resolve({
        status: "ok",
        value: change === "deletion" ? [] : [{ ...reminder, title, done }],
      });
      yield* Fiber.join(reading);

      const list = yield* Today.getAttention();
      const snapshot = yield* Today.getStateSnapshot();
      assert.deepEqual(
        snapshot.todos.map((todo) => [todo.title, todo.done]),
        change === "deletion" ? [] : [[title, done]],
      );
      assert.deepEqual(
        list.attentionTodos.map((todo) => todo.title),
        change === "rename" ? [title] : [],
      );
      assert.equal(list.storeVersion, snapshot.storeVersion);
      if (change === "rename") {
        vi.setSystemTime(now.getTime() + 31 * 60_000);
        assert.deepEqual(yield* claimBoth(), [{ todo: null }, { todo: null }]);
      }
      assert.equal(mac.mock.calls.length, 1);
    }).pipe(Effect.provide(layers)),
);
