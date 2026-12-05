// @effect-diagnostics globalTimers:off -- Browser timers drive this renderer-side coordinator.
import { executeAtomQuery, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, VibeBossTodayAttentionTodo } from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import { Atom, type AtomRegistry } from "effect/reactivity";

import {
  freeToRemind,
  mayClaimReminder,
  reasonsLine,
  type ReminderGate,
} from "./components/vibeboss/todayAttention";
import { getClientSettings } from "./hooks/useSettings";
import { m } from "./i18n/messages";
import { primaryEnvironmentIdAtom } from "./state/primaryEnvironment";
import { environmentQueryDataAtom } from "./state/query";
import { vibeBossEnvironment } from "./state/vibeboss";
import { hasDesktopNotifications } from "./threadNotifications";
import { readHudAppearance } from "./vibebossAppearance";

/** The lightweight read also catches a finished scheduled extraction and a free slot opening. */
const POLL_MS = 5 * 60_000;
const CLAIM_RETRY_MS = 60_000;

export interface TodayAttentionView {
  readonly environmentId: EnvironmentId;
  readonly attentionTodos: ReadonlyArray<VibeBossTodayAttentionTodo>;
  readonly nextSnoozeAt: string | null;
}

export interface TodayNotice {
  readonly environmentId: string;
  readonly todoId: string;
  readonly at: string;
}

const attentionQuery = (environmentId: EnvironmentId) =>
  vibeBossEnvironment.todayAttention({ environmentId, input: {} });

/**
 * The one "do now" list behind the Today page, the HUD and notifications. Today only reads the
 * primary environment, so this follows it. An environment without Today answers an empty list.
 */
export const todayAttentionAtom = Atom.make((get): TodayAttentionView | null => {
  const environmentId = get(primaryEnvironmentIdAtom);
  if (environmentId === null) return null;
  const data = get(environmentQueryDataAtom(attentionQuery(environmentId)));
  return data === null
    ? null
    : {
        environmentId,
        attentionTodos: data.attentionTodos,
        nextSnoozeAt: data.nextSnoozeAt,
      };
}).pipe(Atom.withLabel("vibeboss-today-attention"));

/** Set when this window wins a reminder; the HUD peeks at that one to-do. */
export const todayNoticeAtom = Atom.make<TodayNotice | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("vibeboss-today-notice"),
);

/** After any change to a to-do, wherever it was made, every surface reads the lists again. */
export function refreshTodayLists(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
) {
  registry.refresh(attentionQuery(environmentId));
  registry.refresh(vibeBossEnvironment.today({ environmentId, input: {} }));
}

/** Opens Today on its to-do tab with one to-do selected. */
export function openTodayTodo(router: AnyRouter, todoId: string) {
  void window.desktopBridge?.revealWindow().catch(() => undefined);
  void router.navigate({
    to: "/today",
    search: { tab: "todos", todo: todoId, at: Date.now() },
  });
}

function localGate(): ReminderGate {
  const hud = readHudAppearance();
  const bridge = window.desktopBridge;
  return {
    doNotDisturb: hud.enabled && hud.doNotDisturb,
    canNotify:
      hasDesktopNotifications(getClientSettings().notificationMode) &&
      typeof Notification !== "undefined" &&
      Notification.permission === "granted",
    canPeek: hud.enabled && !!bridge?.setVibeBossHud && bridge.getClientPlatform() === "darwin",
  };
}

/**
 * Keeps the "do now" list fresh while the app runs, on any page, and turns one claimed item at a
 * time into a desktop notification and a HUD peek. The server hands each reminder to one window.
 */
export function startTodayReminders(
  registry: AtomRegistry.AtomRegistry,
  router: AnyRouter,
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let claiming = false;
  let lastClaimTry = 0;

  const refresh = () => {
    const environmentId = registry.get(primaryEnvironmentIdAtom);
    if (environmentId !== null) registry.refresh(attentionQuery(environmentId));
  };
  const scheduleRefresh = (nextSnoozeAt: string | null) => {
    clearTimeout(timer);
    const snoozeWait = Date.parse(nextSnoozeAt ?? "") - Date.now() + 1_000;
    const wait = Number.isFinite(snoozeWait)
      ? Math.max(1_000, Math.min(POLL_MS, snoozeWait))
      : POLL_MS;
    timer = setTimeout(refresh, wait);
  };

  const show = (
    environmentId: EnvironmentId,
    todo: VibeBossTodayAttentionTodo,
    notify: boolean,
  ) => {
    registry.set(todayNoticeAtom, {
      environmentId,
      todoId: todo.todoId,
      at: new Date().toISOString(),
    });
    if (!notify) return;
    try {
      const notification = new Notification(todo.title, {
        body: reasonsLine(todo, new Date(), m),
        tag: `vibeboss-today-${todo.todoId}`,
        silent: false,
      });
      notification.addEventListener("click", () => {
        notification.close();
        window.focus();
        openTodayTodo(router, todo.todoId);
      });
    } catch {
      // Some browsers expose Notification but reject desktop presentation.
    }
  };

  const maybeClaim = async (environmentId: EnvironmentId) => {
    const gate = localGate();
    if (claiming || !mayClaimReminder(gate) || Date.now() - lastClaimTry < CLAIM_RETRY_MS) return;
    claiming = true;
    lastClaimTry = Date.now();
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const dayAfter = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 2);
    const meetings = await executeAtomQuery(
      registry,
      vibeBossEnvironment.todayMeetings({
        environmentId,
        input: { from: today.toISOString(), to: dayAfter.toISOString() },
      }),
      { refresh: true, reportFailure: false },
    );
    if (meetings._tag !== "Success" || !freeToRemind(meetings.value, new Date())) {
      claiming = false;
      return;
    }
    const claimed = await runAtomCommand(
      registry,
      vibeBossEnvironment.claimTodayNotification,
      { environmentId, input: {} },
      { reportFailure: false },
    );
    claiming = false;
    if (claimed._tag !== "Success" || claimed.value.todo === null) return;
    // The list may have moved on while the calendar was read.
    if (registry.get(primaryEnvironmentIdAtom) !== environmentId) return;
    show(environmentId, claimed.value.todo, gate.canNotify);
  };

  const unsubscribe = registry.subscribe(
    todayAttentionAtom,
    (view) => {
      scheduleRefresh(view?.nextSnoozeAt ?? null);
      if (view !== null && view.attentionTodos.length > 0) void maybeClaim(view.environmentId);
    },
    { immediate: true },
  );
  const onVisible = () => {
    if (document.visibilityState === "visible") refresh();
  };
  window.addEventListener("focus", refresh);
  document.addEventListener("visibilitychange", onVisible);

  return () => {
    unsubscribe();
    clearTimeout(timer);
    window.removeEventListener("focus", refresh);
    document.removeEventListener("visibilitychange", onVisible);
  };
}
