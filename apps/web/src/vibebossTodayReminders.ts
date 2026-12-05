// @effect-diagnostics globalTimers:off -- Browser timers drive this renderer-side coordinator.
import { executeAtomQuery, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, VibeBossTodayAttentionTodo } from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import { Atom, type AtomRegistry } from "effect/reactivity";

import {
  freeToRemind,
  nextReadDelay,
  type ReminderClaim,
  reminderClaims,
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

/**
 * After a change made outside Today (the HUD), read the list again. An open Today page follows
 * the list's store version, or on an older server its contents, and reloads itself.
 */
export function refreshTodayLists(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
) {
  registry.refresh(attentionQuery(environmentId));
}

/** Opens Today on its to-do tab with one to-do selected. */
export function openTodayTodo(router: AnyRouter, todoId: string) {
  void window.desktopBridge?.revealWindow().catch(() => undefined);
  void router.navigate({
    to: "/today",
    search: { tab: "todos", todo: todoId, at: Date.now() },
  });
}

function localGate(channels: boolean): ReminderGate {
  const hud = readHudAppearance();
  const bridge = window.desktopBridge;
  return {
    doNotDisturb: hud.enabled && hud.doNotDisturb,
    canNotify:
      hasDesktopNotifications(getClientSettings().notificationMode) &&
      typeof Notification !== "undefined" &&
      Notification.permission === "granted",
    canPeek: hud.enabled && !!bridge?.setVibeBossHud && bridge.getClientPlatform() === "darwin",
    channels,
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
    timer = setTimeout(refresh, nextReadDelay(nextSnoozeAt, Date.now(), POLL_MS));
  };

  const peek = (environmentId: EnvironmentId, todo: VibeBossTodayAttentionTodo) =>
    registry.set(todayNoticeAtom, {
      environmentId,
      todoId: todo.todoId,
      at: new Date().toISOString(),
    });
  const notify = (todo: VibeBossTodayAttentionTodo) => {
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

  const claim = async (environmentId: EnvironmentId, kind: ReminderClaim) => {
    const claimed = await runAtomCommand(
      registry,
      vibeBossEnvironment.claimTodayNotification,
      { environmentId, input: kind === "legacy" ? {} : { channel: kind } },
      { reportFailure: false },
    );
    return claimed._tag === "Success" ? claimed.value.todo : null;
  };

  const maybeClaim = async (environmentId: EnvironmentId, channels: boolean) => {
    const claims = reminderClaims(localGate(channels));
    if (claiming || claims.length === 0 || Date.now() - lastClaimTry < CLAIM_RETRY_MS) return;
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
    // Each channel answers on its own; one window can win both, either, or neither.
    const won = await Promise.all(
      claims.map(async (kind) => [kind, await claim(environmentId, kind)] as const),
    );
    claiming = false;
    // The server has counted every reminder it handed out, so each one is shown, even if the
    // primary environment changed meanwhile; a HUD peek for another environment finds no row
    // there and expires on its own.
    for (const [kind, todo] of won) {
      if (todo === null) continue;
      if (kind !== "system") peek(environmentId, todo);
      if (kind !== "hud") notify(todo);
    }
    // The server picks from its latest store, which this window's list may trail; read it now
    // so the HUD gets the claimed row instead of waiting for the next poll.
    if (won.some(([, todo]) => todo !== null)) refresh();
  };

  // Watches every settled read, not just changed data: an unchanged list still needs the next
  // poll, and an unchanged list met by a meeting needs another try once the meeting ends.
  let unsubscribeQuery = () => {};
  const watch = (environmentId: EnvironmentId | null) => {
    unsubscribeQuery();
    clearTimeout(timer);
    if (environmentId === null) {
      unsubscribeQuery = () => {};
      return;
    }
    unsubscribeQuery = registry.subscribe(
      attentionQuery(environmentId),
      (result) => {
        if (result.waiting || result._tag === "Initial") return;
        // A failure still carries the last good answer; its snooze time may be long past.
        const data = result._tag === "Success" ? result.value : null;
        scheduleRefresh(data?.nextSnoozeAt ?? null);
        if (data !== null && data.attentionTodos.length > 0) {
          void maybeClaim(environmentId, data.storeVersion !== undefined);
        }
      },
      { immediate: true },
    );
  };
  const unsubscribe = registry.subscribe(primaryEnvironmentIdAtom, watch, { immediate: true });
  const onVisible = () => {
    if (document.visibilityState === "visible") refresh();
  };
  window.addEventListener("focus", refresh);
  document.addEventListener("visibilitychange", onVisible);

  return () => {
    unsubscribe();
    unsubscribeQuery();
    clearTimeout(timer);
    window.removeEventListener("focus", refresh);
    document.removeEventListener("visibilitychange", onVisible);
  };
}
