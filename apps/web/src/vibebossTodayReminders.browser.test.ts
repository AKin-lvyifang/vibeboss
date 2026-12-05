import type { VibeBossTodayAttentionTodo, VibeBossTodayMeeting } from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { fakeTimers, stubGlobal } from "../test/render";
import { primaryEnvironmentIdAtom } from "./state/primaryEnvironment";
import { startTodayReminders, todayNoticeAtom } from "./vibebossTodayReminders";

const MINUTE = 60_000;

const calls = vi.hoisted(() => ({
  reads: 0,
  meetings: [] as Array<unknown>,
  claims: 0,
  channels: [] as Array<string>,
  wins: {} as Record<string, unknown>,
  onClaim: null as ((registry: unknown) => void) | null,
}));
let attentionTodos: Array<VibeBossTodayAttentionTodo> = [];
let meetingsNow: Array<VibeBossTodayMeeting> = [];
/** Undefined plays an older server, whose list has no store version and no claim channels. */
let storeVersion: number | undefined = 1;
let nextSnoozeAt: string | null = null;
let failReads = false;

vi.mock("./state/primaryEnvironment", async () => {
  const { Atom } = await import("effect/reactivity");
  return { primaryEnvironmentIdAtom: Atom.make("local") };
});
vi.mock("./hooks/useSettings", () => ({
  getClientSettings: () => ({ notificationMode: "notifications" }),
}));
vi.mock("./vibebossAppearance", () => ({
  readHudAppearance: () => ({ enabled: true, doNotDisturb: false }),
}));
vi.mock("@t3tools/client-runtime/state/runtime", () => ({
  executeAtomQuery: vi.fn(async () => {
    calls.meetings.push(meetingsNow.length);
    return {
      _tag: "Success",
      value: { status: "ok", connected: true, meetings: meetingsNow },
    };
  }),
  runAtomCommand: vi.fn(async (registry, _command, target: { input: { channel?: string } }) => {
    calls.claims += 1;
    calls.onClaim?.(registry);
    const channel = target.input.channel ?? "legacy";
    calls.channels.push(channel);
    return { _tag: "Success", value: { todo: calls.wins[channel] ?? null } };
  }),
}));
interface AttentionAnswer {
  readonly storeVersion: number | undefined;
  readonly nextSnoozeAt: string | null;
  readonly attentionTodos: ReadonlyArray<VibeBossTodayAttentionTodo>;
}
let lastGood: AsyncResult.Success<AttentionAnswer, never> = AsyncResult.success({
  storeVersion,
  nextSnoozeAt,
  attentionTodos,
});
const attentionAtom = Atom.make(() => {
  calls.reads += 1;
  // A failed read keeps the last good answer, as the query atoms do.
  if (failReads) {
    return AsyncResult.failure(Cause.fail("offline"), { previousSuccess: Option.some(lastGood) });
  }
  lastGood = AsyncResult.success({ storeVersion, nextSnoozeAt, attentionTodos });
  return lastGood;
});
vi.mock("./state/vibeboss", () => ({
  vibeBossEnvironment: {
    todayAttention: () => attentionAtom,
    today: () => attentionAtom,
    todayMeetings: () => attentionAtom,
    claimTodayNotification: {},
  },
}));

const router = { navigate: vi.fn() } as unknown as AnyRouter;
const todo: VibeBossTodayAttentionTodo = {
  todoId: "a",
  title: "回复施雨纯",
  project: "商服",
  reasons: [{ kind: "overdue", days: 1 }],
  snooze: "tomorrow",
};
const meeting = (start: number, end: number) =>
  ({
    id: "m",
    title: "会",
    start: new Date(start).toISOString(),
    end: new Date(end).toISOString(),
    allDay: false,
    canceled: false,
    myStatus: "accepted",
  }) as VibeBossTodayMeeting;

const AT_TEN = new Date("2026-12-07T10:00:00").getTime();

/** Starts the coordinator on a fresh registry with clean counters; stops it on dispose. */
function startReminders(
  list: Array<VibeBossTodayAttentionTodo> = [],
  meetings: Array<VibeBossTodayMeeting> = [],
  options: {
    readonly storeVersion?: number | undefined;
    readonly nextSnoozeAt?: string | null;
    readonly wins?: Record<string, VibeBossTodayAttentionTodo>;
  } = {},
): Disposable & { readonly registry: AtomRegistry.AtomRegistry } {
  calls.reads = 0;
  calls.meetings = [];
  calls.claims = 0;
  calls.channels = [];
  calls.wins = options.wins ?? {};
  calls.onClaim = null;
  attentionTodos = list;
  meetingsNow = meetings;
  storeVersion = "storeVersion" in options ? options.storeVersion : 1;
  nextSnoozeAt = options.nextSnoozeAt ?? null;
  failReads = false;
  const registry = AtomRegistry.make();
  const stop = startTodayReminders(registry, router);
  return { registry, [Symbol.dispose]: stop };
}

/** A meeting runs from before ten until `end`, so the first try finds it in progress. */
function startRemindersInMeeting(end: number): Disposable {
  return startReminders([todo], [meeting(AT_TEN - 10 * MINUTE, end)]);
}

it("keeps polling when every read brings back the same list", async () => {
  using _timers = fakeTimers();
  using _notification = stubGlobal("Notification", { permission: "granted" });
  using _reminders = startReminders();
  expect(calls.reads).toBe(1);
  await vi.advanceTimersByTimeAsync(5 * MINUTE);
  expect(calls.reads).toBe(2);
  await vi.advanceTimersByTimeAsync(5 * MINUTE);
  expect(calls.reads).toBe(3);
  await vi.advanceTimersByTimeAsync(5 * MINUTE);
  expect(calls.reads).toBe(4);
});

it("tries again after a meeting ends even though the list did not change", async () => {
  using _timers = fakeTimers({ now: AT_TEN });
  using _notification = stubGlobal("Notification", { permission: "granted" });
  using _reminders = startRemindersInMeeting(AT_TEN + 3 * MINUTE);
  await vi.advanceTimersByTimeAsync(0);
  expect(calls.meetings).toHaveLength(1);
  expect(calls.claims).toBe(0);
  await vi.advanceTimersByTimeAsync(5 * MINUTE);
  expect(calls.meetings).toHaveLength(2);
  expect(calls.claims).toBe(1);
});

it("checks again when the window wakes up", async () => {
  using _timers = fakeTimers({ now: AT_TEN });
  using _notification = stubGlobal("Notification", { permission: "granted" });
  using _reminders = startRemindersInMeeting(AT_TEN + MINUTE);
  await vi.advanceTimersByTimeAsync(2 * MINUTE);
  expect(calls.claims).toBe(0);
  window.dispatchEvent(new Event("focus"));
  await vi.advanceTimersByTimeAsync(0);
  expect(calls.claims).toBe(1);
});

const hudBridge = () =>
  stubGlobal("desktopBridge", { setVibeBossHud: vi.fn(), getClientPlatform: () => "darwin" });

it("goes back to the regular poll when a read fails after a snooze came due", async () => {
  using _timers = fakeTimers({ now: AT_TEN });
  using _notification = stubGlobal("Notification", { permission: "denied" });
  using _reminders = startReminders([], [], { nextSnoozeAt: "2026-12-07T10:01:00" });
  expect(calls.reads).toBe(1);
  failReads = true;
  await vi.advanceTimersByTimeAsync(MINUTE + 1_000);
  expect(calls.reads).toBe(2);
  // The failed read still carries the past snooze; it must not drive a retry every second.
  await vi.advanceTimersByTimeAsync(30_000);
  expect(calls.reads).toBe(2);
  // Back online, the server has resumed the snooze and has no other one pending.
  failReads = false;
  nextSnoozeAt = null;
  await vi.advanceTimersByTimeAsync(5 * MINUTE);
  expect(calls.reads).toBe(3);
});

it("peeks on the HUD without notification permission, leaving the system claim alone", async () => {
  using _timers = fakeTimers();
  using _notification = stubGlobal("Notification", { permission: "denied" });
  using _bridge = hudBridge();
  using reminders = startReminders([todo], [], { wins: { hud: todo } });
  await vi.advanceTimersByTimeAsync(0);
  expect(calls.channels).toEqual(["hud"]);
  expect(reminders.registry.get(todayNoticeAtom)?.todoId).toBe("a");
});

it("notifies and peeks when one window wins both channels", async () => {
  using _timers = fakeTimers();
  const shown: Array<string> = [];
  using _notification = stubGlobal(
    "Notification",
    Object.assign(
      class {
        constructor(title: string) {
          shown.push(title);
        }
        addEventListener() {}
      },
      { permission: "granted" },
    ),
  );
  using _bridge = hudBridge();
  using reminders = startReminders([todo], [], { wins: { system: todo, hud: todo } });
  await vi.advanceTimersByTimeAsync(0);
  expect(calls.channels.toSorted()).toEqual(["hud", "system"]);
  expect(shown).toEqual(["回复施雨纯"]);
  expect(reminders.registry.get(todayNoticeAtom)?.todoId).toBe("a");
});

it("keeps the single old claim, and only with notification permission, on an older server", async () => {
  using _timers = fakeTimers();
  using _notification = stubGlobal("Notification", { permission: "denied" });
  using _bridge = hudBridge();
  using _reminders = startReminders([todo], [], { storeVersion: undefined });
  await vi.advanceTimersByTimeAsync(11 * MINUTE);
  expect(calls.reads).toBeGreaterThan(1);
  expect(calls.claims).toBe(0);
});

it("does not drop a claimed reminder when the primary environment switches mid-claim", async () => {
  using _timers = fakeTimers();
  const shown: Array<string> = [];
  using _notification = stubGlobal(
    "Notification",
    Object.assign(
      class {
        constructor(title: string) {
          shown.push(title);
        }
        addEventListener() {}
      },
      { permission: "granted" },
    ),
  );
  using reminders = startReminders([], [], { wins: { system: todo } });
  calls.onClaim = (registry) =>
    (registry as AtomRegistry.AtomRegistry).set(
      primaryEnvironmentIdAtom as unknown as Atom.Writable<string>,
      "other",
    );
  attentionTodos = [todo];
  reminders.registry.refresh(attentionAtom);
  await vi.advanceTimersByTimeAsync(0);
  expect(calls.channels).toEqual(["system"]);
  expect(shown).toEqual(["回复施雨纯"]);
});
