import type {
  EnvironmentId,
  VibeBossTodayAttentionTodo,
  VibeBossTodayLogin,
  VibeBossTodaySnooze,
  VibeBossTodayState,
  VibeBossTodayTodo,
  VibeBossTodayTodoPatch,
} from "@t3tools/contracts";
import { todayStamp } from "./todayTime";
import { Link } from "@tanstack/react-router";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import {
  BellRingIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  ClockIcon,
  FlagIcon,
  ListTodoIcon,
  RefreshCwIcon,
  ListChecksIcon,
  TargetIcon,
  Undo2Icon,
} from "lucide-react";
import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { useEffect, useRef, useState } from "react";

import { isElectron } from "../../env";
import { cn } from "../../lib/utils";
import { usePrimaryEnvironmentId } from "../../state/environments";
import {
  environmentQueryDataAtom,
  useEnvironmentQuery,
  useEnvironmentQueryData,
} from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { Button } from "../ui/button";
import { SidebarInset } from "../ui/sidebar";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { ExtractScheduleButton, ExtractSchedulePanel } from "./TodayExtractSchedule";
import { TodayGoals } from "./TodayGoals";
import { GroupReadingButton, GroupReadingPanel } from "./TodayGroups";
import { TodayInsight, useInsightSeen } from "./TodayInsight";
import { TodayLoginDialog } from "./TodayLoginDialog";
import { TodayMacAccess } from "./TodayMacAccess";
import { TodayMeetings } from "./TodayMeetings";
import {
  newestTodayState,
  type ReceivedTodayState,
  pinnedTodos,
  quietDays,
  reasonShort,
  snoozedTag,
  snoozeLabel,
} from "./todayAttention";
import { PROOF_ICONS, proofLabel, TodayTodoDetail, useWeekdays } from "./TodayTodoDetail";
import { currentFocus, dueLabel, isoDate, rolledOver, weekStart, weekView } from "./todayWeek";

import { useVibeBossTaskRefresh } from "./useVibeBossTaskRefresh";

const POLL_MS = 3000;
const NO_STATE = Atom.make<ReceivedTodayState | null>(null).pipe(
  Atom.withLabel("vibeboss-today-view:none"),
);

/**
 * What an open Today shows: the active read made on opening, overtaken by passive snapshots as
 * the store version moves. It remembers the last pick, so an older answer never wins back; each
 * opening of the page starts that memory over from its own full read.
 */
/** A query's last good full state with the time it arrived, kept through a failed refetch. */
const received = (
  result: AsyncResult.AsyncResult<VibeBossTodayState, unknown>,
): ReceivedTodayState | null => {
  const success =
    result._tag === "Success"
      ? result
      : result._tag === "Failure"
        ? Option.getOrNull(result.previousSuccess)
        : null;
  return success === null ? null : { state: success.value, receivedAt: success.timestamp };
};

const makeTodayViewFamily = () =>
  Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get): ReceivedTodayState | null => {
      const active = received(get(vibeBossEnvironment.today({ environmentId, input: {} })));
      const versioned =
        get(
          environmentQueryDataAtom(
            vibeBossEnvironment.todayAttention({ environmentId, input: {} }),
          ),
        )?.storeVersion !== undefined;
      const passive = versioned
        ? received(get(vibeBossEnvironment.todayStateSnapshot({ environmentId, input: {} })))
        : null;
      return newestTodayState(
        Option.getOrNull(get.self<ReceivedTodayState | null>()),
        active,
        passive,
      );
    }).pipe(Atom.withLabel("vibeboss-today-view")),
  );
/**
 * A tick shown before the server answers. It stands until the page has read the store version
 * that holds it, so the row neither waits for the save nor jumps back while the list reloads.
 */
interface DoneOverride {
  readonly done: boolean;
  readonly at: string;
  readonly until: number;
}
const BULK_UNDO_MS = 10_000;
const SHELVED_FOLD_ID = "today-shelved";
const DONE_FOLD_ID = "today-done";
// The tab panes carry min-w-0 down to their scroll areas: without it a flex child keeps its
// toolbar's full width and pushes the fixed-width side panel past the window edge.

export function TodayPage(props: {
  readonly initialTab?: "meetings" | "todos";
  /** A to-do to select on arrival, e.g. from a reminder. */
  readonly focusTodoId?: string | null;
}) {
  const gt = useGT();
  const environmentId = usePrimaryEnvironmentId();
  const todayAtom =
    environmentId === null ? null : vibeBossEnvironment.today({ environmentId, input: {} });
  const query = useEnvironmentQuery(todayAtom);
  const attentionAtom =
    environmentId === null
      ? null
      : vibeBossEnvironment.todayAttention({ environmentId, input: {} });
  const attentionQuery = useEnvironmentQuery(attentionAtom);
  const attentionData = useEnvironmentQueryData(attentionAtom);
  // A server with store versions also offers a passive snapshot; an older one only the full read.
  const versioned = attentionData?.storeVersion !== undefined;
  const snapshotAtom =
    environmentId === null || !versioned
      ? null
      : vibeBossEnvironment.todayStateSnapshot({ environmentId, input: {} });
  const snapshotQuery = useEnvironmentQuery(snapshotAtom);
  const [todayView] = useState(makeTodayViewFamily);
  const view = useAtomValue(environmentId === null ? NO_STATE : todayView(environmentId));
  const state = view?.state ?? query.data;
  const refreshState = query.refresh;
  const refreshSnapshot = snapshotQuery.refresh;
  const refreshAttention = attentionQuery.refresh;
  // The HUD and notifications read the same "do now" list, so every change reloads both. Only
  // what the user asks for again (retry, sign-in, rechecking access) repeats the full read.
  const refresh = () => {
    if (versioned) refreshSnapshot();
    else refreshState();
    refreshAttention();
  };
  const refreshActive = () => {
    refreshState();
    refreshAttention();
  };
  const running = state?.running ?? null;
  // The page-wide side panels; a tab's own panels (schedule, to-do detail) hide while one is open.
  const [side, setSide] = useState<"goals" | "goalsFromGroups" | "groups" | null>(null);
  const [tab, setTab] = useState<"meetings" | "todos" | "insight">(props.initialTab ?? "meetings");
  const [openedAt] = useState(() => Date.now());
  // Moves with every read, so a snooze that has come due shows as due, not as still snoozed.
  const now = new Date(
    Math.max(
      openedAt,
      query.dataUpdatedAt,
      snapshotQuery.dataUpdatedAt,
      attentionQuery.dataUpdatedAt,
    ),
  );
  const openTodos =
    state?.todos.filter((todo) => !todo.done && todo.tier !== "lo" && todo.shelvedAt === undefined)
      .length ?? 0;
  const insights = useEnvironmentQuery(
    environmentId === null
      ? null
      : vibeBossEnvironment.todayInsights({ environmentId, input: { date: null } }),
  );
  const { seen, markSeen } = useInsightSeen();
  const newest = insights.data?.days[0] ?? "";
  const unread = tab !== "insight" && newest > seen;
  const [login, setLogin] = useState<{
    readonly environmentId: EnvironmentId;
    readonly state: VibeBossTodayLogin;
  } | null>(null);
  const startLogin = useAtomCommand(vibeBossEnvironment.startTodayLogin);
  const openingLogin = useRef<{
    readonly environmentId: EnvironmentId;
    readonly controller: AbortController;
  } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- discard a start response if the user leaves this device
  useEffect(
    () => () => {
      const request = openingLogin.current;
      if (request === null || request.environmentId !== environmentId) return;
      request.controller.abort();
      openingLogin.current = null;
    },
    [environmentId],
  );

  const openLogin = async () => {
    if (environmentId === null || openingLogin.current?.environmentId === environmentId) return;
    openingLogin.current?.controller.abort();
    const controller = new AbortController();
    openingLogin.current = { environmentId, controller };
    const result = await startLogin({ environmentId, input: {} }, { signal: controller.signal });
    if (controller.signal.aborted) return;
    openingLogin.current = null;
    if (result._tag === "Success") setLogin({ environmentId, state: result.value });
  };

  const storeVersion = attentionData?.storeVersion;
  const shownVersion = state?.storeVersion;
  const listReadAt = attentionQuery.dataUpdatedAt;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- another window or the HUD saved to the store on the server; take its passive snapshot. Checked after every good list read, so a failed snapshot is retried on the next one rather than in a loop
  useEffect(() => {
    if (listReadAt === 0 || storeVersion === undefined || shownVersion === undefined) return;
    if (storeVersion > shownVersion) refreshSnapshot();
  }, [listReadAt, storeVersion, shownVersion, refreshSnapshot]);

  const seenAttention = useRef(attentionData);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- an older server has no store version; a changed list is the only sign another window changed something
  useEffect(() => {
    const previous = seenAttention.current;
    seenAttention.current = attentionData;
    if (!versioned && previous !== null && attentionData !== previous) refreshState();
  }, [attentionData, versioned, refreshState]);

  const extractionQuery = versioned ? snapshotQuery : query;
  useVibeBossTaskRefresh({
    scope: environmentId,
    active: state === null ? null : running !== null,
    intervalMs: POLL_MS,
    refresh: () => {
      if (!extractionQuery.isPending) extractionQuery.refresh();
    },
    onFinished: refreshAttention,
  });

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="@container/today relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b @max-lg/today:gap-2">
          <h1
            className={cn(
              "shrink-0 font-medium text-sm",
              openTodos > 0 && unread ? "@max-[27rem]/today:sr-only" : "@max-[25rem]/today:sr-only",
            )}
          >
            {gt`Today`}
          </h1>
          <ToggleGroup
            aria-label={gt`Today`}
            className="ml-3 min-w-0 @max-lg/today:ml-0"
            value={[tab]}
            onValueChange={(next) => {
              if (next[0] === "meetings" || next[0] === "todos" || next[0] === "insight") {
                setTab(next[0]);
              }
            }}
          >
            <Toggle value="meetings">
              <T>Meetings</T>
            </Toggle>
            <Toggle value="todos">
              <T>To-dos</T>
              {openTodos > 0 ? (
                <span className="text-muted-foreground tabular-nums">{openTodos}</span>
              ) : null}
            </Toggle>
            <Toggle value="insight" className="shrink">
              <span className="truncate">
                <T>Work insight</T>
              </span>
              {unread ? <span className="size-1.5 shrink-0 rounded-full bg-primary" /> : null}
            </Toggle>
          </ToggleGroup>
          <Button
            className="ml-auto"
            size="sm"
            variant="outline"
            onClick={() => setSide(side === "goals" || side === "goalsFromGroups" ? null : "goals")}
          >
            <TargetIcon />
            <span className="@max-[38rem]/today:sr-only">
              <T>Goals & principles</T>
            </span>
          </Button>
        </WorkspacePageHeader>
        {environmentId === null || state === undefined || state === null ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6">
            {query.error && !query.isPending ? (
              <>
                <p
                  role="alert"
                  className="flex max-w-full items-start gap-2 break-all text-destructive text-sm"
                >
                  <CircleAlertIcon className="mt-0.5 size-4 shrink-0" />
                  {query.error}
                </p>
                <Button size="sm" variant="outline" onClick={refreshActive}>
                  {gt`Retry`}
                </Button>
              </>
            ) : (
              <Spinner />
            )}
          </div>
        ) : (
          <div className="flex min-h-0 min-w-0 flex-1 @max-xl/today:relative">
            {tab === "meetings" ? (
              <TodayMeetings
                environmentId={environmentId}
                now={now}
                detailHidden={side !== null}
                onDetailOpen={() => setSide(null)}
              />
            ) : tab === "insight" ? (
              <TodayInsight
                environmentId={environmentId}
                state={state}
                refreshState={refresh}
                detailHidden={side !== null}
                onDetailOpen={() => setSide(null)}
                onOpenGroups={() => setSide(side === "groups" ? null : "groups")}
                onLogin={() => void openLogin()}
                onOpenMeetings={() => setTab("meetings")}
                onSeen={markSeen}
              />
            ) : (
              <TodayBody
                environmentId={environmentId}
                state={state}
                attention={attentionQuery.data?.attentionTodos ?? state.attentionTodos ?? []}
                now={now}
                focusTodoId={props.focusTodoId ?? null}
                refresh={refresh}
                refreshActive={refreshActive}
                detailHidden={side !== null}
                onDetailOpen={() => setSide(null)}
                onOpenGoals={() => setSide("goals")}
                onOpenGroups={() => setSide(side === "groups" ? null : "groups")}
                onLogin={() => void openLogin()}
              />
            )}
            {side === "goals" || side === "goalsFromGroups" ? (
              <TodayGoals
                environmentId={environmentId}
                state={state}
                onClose={() => setSide(null)}
                onSaved={refresh}
                onBack={side === "goalsFromGroups" ? () => setSide("groups") : undefined}
              />
            ) : side === "groups" ? (
              <GroupReadingPanel
                environmentId={environmentId}
                state={state}
                onOpenGoals={() => setSide("goalsFromGroups")}
                onClose={() => setSide(null)}
              />
            ) : null}
          </div>
        )}
      </div>
      {environmentId !== null && login?.environmentId === environmentId ? (
        <TodayLoginDialog
          key={environmentId}
          environmentId={environmentId}
          initial={login.state}
          onClose={() => setLogin(null)}
          onSignedIn={refreshActive}
        />
      ) : null}
    </SidebarInset>
  );
}

function TodayBody(props: {
  readonly environmentId: EnvironmentId;
  readonly state: VibeBossTodayState;
  readonly attention: ReadonlyArray<VibeBossTodayAttentionTodo>;
  readonly focusTodoId: string | null;
  readonly now: Date;
  readonly refresh: () => void;
  /** The full read again, for what only it checks: Reminders access, the agent's sign-in. */
  readonly refreshActive: () => void;
  readonly onOpenGoals: () => void;
  readonly onOpenGroups: () => void;
  readonly detailHidden: boolean;
  readonly onDetailOpen: () => void;
  readonly onLogin: () => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const weekdays = useWeekdays();
  const { environmentId, state, refresh } = props;
  const update = useAtomCommand(vibeBossEnvironment.updateToday);
  const setDone = useAtomCommand(vibeBossEnvironment.setTodayDone);
  const [overrides, setOverrides] = useState<ReadonlyMap<string, DoneOverride>>(new Map());
  const extract = useAtomCommand(vibeBossEnvironment.extractToday);
  const undoAuto = useAtomCommand(vibeBossEnvironment.undoTodayAutoDone);
  const restore = useAtomCommand(vibeBossEnvironment.restoreTodayShelved);
  const snooze = useAtomCommand(vibeBossEnvironment.snoozeTodayTodo);
  const unsnooze = useAtomCommand(vibeBossEnvironment.unsnoozeTodayTodo);
  const [week, setWeek] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(props.focusTodoId);
  const [showSkipped, setShowSkipped] = useState(false);
  const [showShelved, setShowShelved] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const { now } = props;
  const start = weekStart(now, week);
  const end = new Date(start.getTime() + 6 * 86_400_000);
  const archive = useEnvironmentQuery(
    vibeBossEnvironment.todayArchive({
      environmentId,
      input: { from: isoDate(start), to: isoDate(weekStart(now, week + 1)) },
    }),
  );
  const archived = archive.data?.todos ?? [];
  const shownVersion = state.storeVersion ?? 0;
  const liveTodos = state.todos.map((todo) => {
    const override = overrides.get(todo.id);
    return override === undefined || shownVersion >= override.until || todo.done === override.done
      ? todo
      : { ...todo, done: override.done, doneAt: override.done ? override.at : undefined };
  });
  const todos = [...liveTodos, ...archived];
  // "Do now" is about the present, so it only sits on top of this week.
  const pinned = week === 0 ? pinnedTodos(props.attention, liveTodos) : [];
  const pinnedIds = new Set(pinned.map((entry) => entry.todo.id));
  const view = weekView(
    todos.filter((todo) => !pinnedIds.has(todo.id)),
    state.projects,
    start,
    now,
  );
  const selected = todos.find((todo) => todo.id === selectedId) ?? null;
  const readOnly = (todo: VibeBossTodayTodo) => archived.includes(todo);
  const focus = currentFocus(state.goals);
  const range = `${start.getMonth() + 1}-${start.getDate()} ~ ${end.getMonth() + 1}-${end.getDate()}`;
  const autoDoneShown = view.done.filter((todo) => todo.doneBy === "auto").length;

  const patch = async (todo: VibeBossTodayTodo, next: VibeBossTodayTodoPatch) => {
    await update({ environmentId, input: { id: todo.id, patch: next } });
    refresh();
  };

  const markDone = async (targets: ReadonlyArray<VibeBossTodayTodo>, done: boolean) => {
    const ids = targets.map((todo) => todo.id);
    const at = new Date().toISOString();
    setOverrides((previous) => {
      const next = new Map(previous);
      for (const id of ids) next.set(id, { done, at, until: Infinity });
      return next;
    });
    const result = await setDone({ environmentId, input: { ids, done } });
    const until = result._tag === "Success" ? result.value.storeVersion : 0;
    setOverrides((previous) => {
      const next = new Map(previous);
      // A later click on the same row owns its entry now.
      for (const id of ids) if (next.get(id)?.at === at) next.set(id, { done, at, until });
      return next;
    });
    refresh();
    if (result._tag !== "Success") {
      toastManager.add({ type: "error", title: gt`Couldn't save that. Try again.` });
    }
  };

  const toggleDone = (todo: VibeBossTodayTodo) => {
    const done = !todo.done;
    void markDone([todo], done);
    if (!done) return;
    toastManager.add({
      type: "success",
      data: { hideProgressBar: true },
      title: gt`Done: ${{ title: todo.title }}`,
      actionProps: { children: gt`Undo`, onClick: () => void markDone([todo], false) },
    });
  };

  const completeAll = (targets: ReadonlyArray<VibeBossTodayTodo>) => {
    const count = targets.length;
    if (count === 0) return;
    void markDone(targets, true);
    toastManager.add({
      type: "success",
      data: { hideProgressBar: true },
      timeout: BULK_UNDO_MS,
      title: gt`${plural({ count }, { one: part`Done: ${{ count }} to-do`, other: part`Done: ${{ count }} to-dos` })}`,
      actionProps: { children: gt`Undo`, onClick: () => void markDone(targets, false) },
    });
  };

  const runUnsnooze = async (todo: VibeBossTodayTodo) => {
    await unsnooze({ environmentId, input: { id: todo.id } });
    refresh();
  };

  const runSnooze = async (todo: VibeBossTodayTodo, mode: VibeBossTodaySnooze) => {
    const result = await snooze({ environmentId, input: { id: todo.id, snooze: mode } });
    refresh();
    if (result._tag !== "Success") return;
    toastManager.add({
      type: "success",
      data: { hideProgressBar: true },
      title:
        mode === "later"
          ? gt`Remind later: ${{ title: todo.title }}`
          : gt`Remind tomorrow: ${{ title: todo.title }}`,
      actionProps: { children: gt`Undo`, onClick: () => void runUnsnooze(todo) },
    });
  };

  const runUndoAuto = async (todo: VibeBossTodayTodo) => {
    const result = await undoAuto({ environmentId, input: { id: todo.id } });
    refresh();
    if (result._tag === "Success") {
      toastManager.add({
        type: "success",
        title: gt`Back in your to-dos. This one won't be completed automatically again.`,
      });
    }
  };

  const runRestore = async (todo: VibeBossTodayTodo) => {
    const result = await restore({ environmentId, input: { id: todo.id } });
    refresh();
    if (result._tag === "Success") {
      toastManager.add({ type: "success", title: gt`Back in your to-dos` });
    }
  };

  const runExtract = async () => {
    await extract({ environmentId, input: {} });
    refresh();
  };

  const review = () => {
    setShowShelved(true);
    setShowDone(true);
    requestAnimationFrame(() =>
      (
        document.getElementById(SHELVED_FOLD_ID) ?? document.getElementById(DONE_FOLD_ID)
      )?.scrollIntoView({
        behavior: "smooth",
        block: "start",
      }),
    );
  };

  const select = (todo: VibeBossTodayTodo) => {
    props.onDetailOpen();
    setScheduleOpen(false);
    const opening = todo.id !== selectedId || props.detailHidden;
    setSelectedId(opening ? todo.id : null);
    if (opening && todo.newsAt !== undefined && !readOnly(todo)) {
      void patch(todo, { seenNewsAt: todo.newsAt });
    }
  };

  const row = (todo: VibeBossTodayTodo) => (
    <TodoRow
      key={todo.id}
      todo={todo}
      selected={todo.id === selectedId}
      now={now}
      weekdays={weekdays}
      readOnly={readOnly(todo)}
      onSelect={() => select(todo)}
      onToggleDone={() => toggleDone(todo)}
      onToggleFlag={() => void patch(todo, { tier: todo.tier === "hi" ? "mid" : "hi" })}
      onUndoAuto={() => void runUndoAuto(todo)}
      onRestore={() => void runRestore(todo)}
    />
  );

  const openShown = [
    ...pinned.map((entry) => entry.todo),
    ...view.groups.flatMap((group) => group.todos),
  ].filter((todo) => !todo.done && !readOnly(todo));

  const selectedAttention = pinned.find((entry) => entry.todo.id === selectedId)?.attention;

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <div className="scrollbar-gutter-both min-h-0 min-w-0 flex-1 overflow-y-auto">
        <div className="@container/todos mx-auto flex w-full max-w-4xl flex-col gap-5 px-6 py-6">
          {focus !== "" ? (
            <button
              type="button"
              className="flex items-center gap-3 rounded-lg border bg-card px-4 py-3 text-left hover:bg-accent/50"
              onClick={props.onOpenGoals}
            >
              <div className="min-w-0 flex-1">
                <div className="font-medium text-sm">
                  <T>Current focus</T>
                </div>
                <p className="mt-1 text-sm">{focus}</p>
              </div>
              <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
            </button>
          ) : null}
          {pinned.length > 0 ? (
            <section className="overflow-hidden rounded-lg border border-warning/35 bg-warning/7">
              <div className="flex items-center gap-2 px-3 pt-2.5 pb-1 font-medium text-sm">
                <BellRingIcon className="size-4 text-warning" />
                <h2 className="flex-1">
                  <T>Do now</T>
                </h2>
                <Button
                  size="sm"
                  variant="ghost-muted"
                  onClick={() => completeAll(pinned.map((entry) => entry.todo))}
                >
                  <ListChecksIcon />
                  <T>Complete all</T>
                </Button>
              </div>
              {pinned.map(({ todo, attention }) => {
                const [first, ...rest] = attention.reasons.map((reason) =>
                  reasonShort(reason, now, resolve),
                );
                return (
                  <div
                    key={todo.id}
                    className={cn(
                      "flex items-start gap-3 px-3 py-2.5 hover:bg-warning/8",
                      todo.id === selectedId && "bg-accent/60",
                    )}
                  >
                    <button
                      type="button"
                      aria-label={gt`Mark done`}
                      className="mt-0.5 size-4.5 shrink-0 rounded-full border-2 border-warning/55 hover:border-foreground"
                      onClick={() => toggleDone(todo)}
                    />
                    <button
                      type="button"
                      className="min-w-0 flex-1 text-left"
                      onClick={() => select(todo)}
                    >
                      <div className="truncate text-sm">{todo.title}</div>
                      <div className="mt-0.5 truncate text-muted-foreground text-xs">
                        {first !== undefined ? <span className="text-warning">{first}</span> : null}
                        {[...rest, todo.project].map((part) => ` · ${part}`).join("")}
                      </div>
                    </button>
                    <Button
                      size="sm"
                      variant="ghost-muted"
                      onClick={() => void runSnooze(todo, attention.snooze)}
                    >
                      {snoozeLabel(attention.snooze, resolve)}
                    </Button>
                  </div>
                );
              })}
            </section>
          ) : null}
          <div className="flex flex-wrap items-center gap-x-1 gap-y-2">
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={gt`Previous week`}
              onClick={() => setWeek(week - 1)}
            >
              <ChevronLeftIcon />
            </Button>
            <span className="shrink-0 whitespace-nowrap font-medium text-sm">
              {week === 0
                ? gt`This week`
                : week === -1
                  ? gt`Last week`
                  : week === 1
                    ? gt`Next week`
                    : ""}
            </span>
            <span className="ml-2 shrink-0 whitespace-nowrap text-muted-foreground text-sm tabular-nums">
              {range}
            </span>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={gt`Next week`}
              onClick={() => setWeek(week + 1)}
            >
              <ChevronRightIcon />
            </Button>
            {openShown.length > 1 ? (
              <Button
                size="sm"
                variant="ghost-muted"
                aria-label={gt`Complete every to-do shown`}
                onClick={() => completeAll(openShown)}
              >
                <ListChecksIcon />
                <T>Complete all</T>
              </Button>
            ) : null}
            {/* Takes the rest of the row; drops to its own line when under 18rem is left. */}
            <div className="flex min-w-72 flex-1 basis-0 justify-end">
              <ExtractStatus
                state={state}
                onExtract={() => void runExtract()}
                onSchedule={() => {
                  props.onDetailOpen();
                  setSelectedId(null);
                  setScheduleOpen(!scheduleOpen || props.detailHidden);
                }}
                onGroups={() => {
                  setSelectedId(null);
                  setScheduleOpen(false);
                  props.onOpenGroups();
                }}
                onLogin={props.onLogin}
              />
            </div>
          </div>
          {week === 0 && state.running === null ? (
            <RunSummary lastRun={state.lastRun} onReview={review} />
          ) : null}
          {state.reminders === "denied" ? (
            <TodayMacAccess
              environmentId={environmentId}
              pane="reminders"
              compact
              onRecheck={props.refreshActive}
            />
          ) : null}
          {state.lastRun !== null && state.lastRun.gaps.length > 0 ? (
            <p className="flex items-start gap-2 text-muted-foreground text-xs">
              <CircleAlertIcon className="mt-0.5 size-3.5 shrink-0 text-warning" />
              <span>
                <T>
                  Couldn't read: <Var>{state.lastRun.gaps.join("; ")}</Var>. Check these in Lark
                  yourself.
                </T>
              </span>
            </p>
          ) : null}
          {pinned.length === 0 &&
          view.groups.length === 0 &&
          view.skipped.length === 0 &&
          view.shelved.length === 0 &&
          view.done.length === 0 ? (
            <EmptyWeek state={state} onInstall={props.onLogin} />
          ) : null}
          {view.groups.map((group) => {
            const important = group.todos.filter((todo) => todo.tier === "hi").length;
            return (
              <section key={group.project} className="flex flex-col gap-2">
                <h2 className="flex items-center gap-2 font-medium text-sm">
                  {group.project}
                  <span className="font-normal text-muted-foreground text-xs">
                    {group.todos.length}
                  </span>
                  {important > 0 ? (
                    <span className="flex items-center gap-0.5 font-normal text-warning text-xs">
                      <FlagIcon className="size-3" />
                      {important}
                    </span>
                  ) : null}
                </h2>
                <div className="overflow-hidden rounded-lg border bg-card">
                  {group.todos.map(row)}
                </div>
              </section>
            );
          })}
          {view.skipped.length > 0 ? (
            <Fold
              label={gt`Nothing to do`}
              count={view.skipped.length}
              open={showSkipped}
              onToggle={() => setShowSkipped(!showSkipped)}
            >
              {view.skipped.map(row)}
            </Fold>
          ) : null}
          {view.shelved.length > 0 ? (
            <Fold
              id={SHELVED_FOLD_ID}
              label={gt`Shelved`}
              count={view.shelved.length}
              open={showShelved}
              onToggle={() => setShowShelved(!showShelved)}
            >
              {view.shelved.map(row)}
            </Fold>
          ) : null}
          {view.done.length > 0 ? (
            <Fold
              id={DONE_FOLD_ID}
              label={gt`Completed`}
              extra={
                autoDoneShown > 0 ? gt`${{ count: autoDoneShown }} completed automatically` : null
              }
              count={view.done.length}
              open={showDone}
              onToggle={() => setShowDone(!showDone)}
            >
              {view.done.map(row)}
            </Fold>
          ) : null}
        </div>
      </div>
      {scheduleOpen && !props.detailHidden ? (
        <ExtractSchedulePanel
          environmentId={environmentId}
          state={state}
          onSaved={refresh}
          onClose={() => setScheduleOpen(false)}
        />
      ) : null}
      {selected !== null && !props.detailHidden ? (
        <TodayTodoDetail
          key={selected.id}
          todo={selected}
          projects={state.projects}
          now={now}
          readOnly={readOnly(selected)}
          attention={selectedAttention ?? null}
          onPatch={(next) => void patch(selected, next)}
          actions={{
            onToggleDone: () => toggleDone(selected),
            onUndoAuto: () => void runUndoAuto(selected),
            onRestore: () => void runRestore(selected),
            onSnooze: (mode) => void runSnooze(selected, mode),
            onUnsnooze: () => void runUnsnooze(selected),
          }}
          onClose={() => setSelectedId(null)}
        />
      ) : null}
    </div>
  );
}

/** "Read 36: 4 completed automatically, 2 shelved, 1 new", after a run that did any of that. */
function RunSummary(props: {
  readonly lastRun: VibeBossTodayState["lastRun"];
  readonly onReview: () => void;
}) {
  const gt = useGT();
  const last = props.lastRun;
  if (last === null || last.error !== null) return null;
  const autoDone = last.autoDone ?? 0;
  const shelved = last.shelved ?? 0;
  if (autoDone === 0 && shelved === 0) return null;
  const read = last.messages;
  const added = last.added;
  return (
    <div className="flex items-center gap-2 text-muted-foreground text-xs">
      <ListChecksIcon className="size-3.5 shrink-0 text-primary" />
      <span className="min-w-0">
        {autoDone > 0 && shelved > 0 ? (
          <T>
            Read <Var>{read}</Var>: completed{" "}
            <b className="font-medium text-foreground">
              <Var>{autoDone}</Var>
            </b>{" "}
            automatically, shelved{" "}
            <b className="font-medium text-foreground">
              <Var>{shelved}</Var>
            </b>
            , added{" "}
            <b className="font-medium text-foreground">
              <Var>{added}</Var>
            </b>
          </T>
        ) : autoDone > 0 ? (
          <T>
            Read <Var>{read}</Var>: completed{" "}
            <b className="font-medium text-foreground">
              <Var>{autoDone}</Var>
            </b>{" "}
            automatically, added{" "}
            <b className="font-medium text-foreground">
              <Var>{added}</Var>
            </b>
          </T>
        ) : (
          <T>
            Read <Var>{read}</Var>: shelved{" "}
            <b className="font-medium text-foreground">
              <Var>{shelved}</Var>
            </b>
            , added{" "}
            <b className="font-medium text-foreground">
              <Var>{added}</Var>
            </b>
          </T>
        )}
      </span>
      <Button size="xs" variant="link" onClick={props.onReview}>
        {gt({ context: "verb, checks what extraction did automatically" })`Review`}
      </Button>
    </div>
  );
}

function ExtractStatus(props: {
  readonly state: VibeBossTodayState;
  readonly onExtract: () => void;
  readonly onSchedule: () => void;
  readonly onGroups: () => void;
  readonly onLogin: () => void;
}) {
  const gt = useGT();
  const { state } = props;
  if (!state.agent.installed) return null;
  if (!state.agent.added) return <AddDoubaoButton />;
  if (state.running !== null) {
    return (
      <span className="flex items-center gap-1.5 text-muted-foreground text-xs">
        <Spinner className="size-3.5" />
        {state.running.phase === "fetching"
          ? gt`Reading Lark messages`
          : state.running.step !== undefined
            ? gt`Processing batch ${{ step: state.running.step }}`
            : gt`Sorting out to-dos`}
      </span>
    );
  }
  if (!state.agent.signedIn) {
    return (
      <Button size="sm" variant="ghost-muted" onClick={props.onLogin}>
        <CircleAlertIcon className="text-warning" />
        <T>Doubao Work is signed out</T>
      </Button>
    );
  }
  const last = state.lastRun;
  const lastText =
    last === null
      ? null
      : last.error !== null
        ? last.messages > 0
          ? gt`Processed ${{ count: last.messages }} messages before stopping: ${{ reason: last.error }}`
          : last.error
        : // The counts live in the summary line below; the toolbar only says when.
          todayStamp(last.at);
  return (
    <span className="flex min-w-0 items-center gap-2">
      <ExtractScheduleButton
        schedule={state.schedule}
        model={state.model}
        onClick={props.onSchedule}
      />
      <GroupReadingButton summary={state.groupSummary} onClick={props.onGroups} />
      {lastText !== null ? (
        <span
          className={cn(
            // Gives way first when the toolbar is tight; the buttons stay clickable.
            "min-w-0 shrink-[1000] truncate text-xs",
            last?.error ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {lastText}
        </span>
      ) : null}
      <Button size="sm" variant="outline" onClick={props.onExtract}>
        <RefreshCwIcon />
        <T>Extract now</T>
      </Button>
    </span>
  );
}

/** Today pulls Lark to-dos through the Doubao Work provider, so it is set up in one place. */
function AddDoubaoButton() {
  return (
    <Button
      size="sm"
      variant="outline"
      render={<Link to="/settings/providers" search={{ add: "doubao" }} />}
    >
      <T>Add Doubao Work in providers</T>
    </Button>
  );
}

function EmptyWeek(props: { readonly state: VibeBossTodayState; readonly onInstall: () => void }) {
  const { agent } = props.state;
  return (
    <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed px-6 py-12 text-center text-muted-foreground text-sm">
      <ListTodoIcon className="size-5" />
      {agent.installed && !agent.added ? (
        <>
          <T>To-dos come from your Lark chats, read by Doubao Work. Add it in providers first.</T>
          <AddDoubaoButton />
        </>
      ) : agent.installed ? (
        <T>
          No to-dos this week. Doubao Work reads your Lark chats every day and lists what needs you.
        </T>
      ) : (
        <>
          <T>
            Install Doubao Work and sign in: it reads your Lark chats every day and lists what needs
            you.
          </T>
          <Button size="sm" variant="outline" onClick={props.onInstall}>
            <T>Install Doubao Work</T>
          </Button>
        </>
      )}
    </div>
  );
}

function Fold(props: {
  readonly label: string;
  /** A short note beside the label, such as how many were completed automatically. */
  readonly extra?: string | null;
  readonly count: number;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly children: React.ReactNode;
  readonly id?: string;
}) {
  return (
    <div id={props.id} className="scroll-mt-4 overflow-hidden rounded-lg border bg-card">
      <button
        type="button"
        className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-muted-foreground text-sm hover:bg-accent/50"
        onClick={props.onToggle}
      >
        <ChevronRightIcon
          className={cn("size-4 transition-transform", props.open && "rotate-90")}
        />
        <span>{props.label}</span>
        {props.extra ? <span className="text-primary text-xs">{props.extra}</span> : null}
        <span className="flex-1" />
        <span className="text-xs tabular-nums">{props.count}</span>
      </button>
      {props.open ? <div className="border-t">{props.children}</div> : null}
    </div>
  );
}

function TodoRow(props: {
  readonly todo: VibeBossTodayTodo;
  readonly selected: boolean;
  readonly now: Date;
  readonly weekdays: ReadonlyArray<string>;
  readonly readOnly: boolean;
  readonly onSelect: () => void;
  readonly onToggleDone: () => void;
  readonly onToggleFlag: () => void;
  readonly onUndoAuto: () => void;
  readonly onRestore: () => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const { todo } = props;
  const people = todo.people.slice(0, 2).join("、") + (todo.people.length > 2 ? " …" : "");
  const rolled = rolledOver(todo, props.now);
  const proof = todo.done && todo.doneBy === "auto" ? (todo.doneProof ?? null) : null;
  const shelved = !todo.done && todo.shelvedAt !== undefined;
  const snoozed = snoozedTag(todo, props.now, resolve);
  const hasDetails =
    proof !== null || shelved || snoozed !== null || people !== "" || todo.due !== null;
  let trailing: React.ReactNode;
  if (proof !== null) {
    const ProofIcon = PROOF_ICONS[proof.kind];
    trailing = (
      <>
        <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap text-muted-foreground text-xs">
          <ProofIcon className="size-3.5" />
          {proofLabel(proof.label, resolve)}
        </span>
        {props.readOnly ? null : (
          <Button
            size="xs"
            variant="ghost-muted"
            className="invisible group-hover:visible pointer-coarse:visible @max-md/todos:order-last"
            onClick={props.onUndoAuto}
          >
            <Undo2Icon />
            {gt({ context: "verb, takes back an automatic completion" })`Undo`}
          </Button>
        )}
        <span className="w-24 shrink-0 text-right text-muted-foreground text-xs tabular-nums @max-md/todos:ml-auto @max-md/todos:w-auto">
          {todo.doneAt === undefined ? "" : dayStamp(todo.doneAt, props.now, gt`Today`)}
        </span>
      </>
    );
  } else if (shelved) {
    trailing = (
      <>
        <span className="shrink-0 whitespace-nowrap text-muted-foreground text-xs">
          {gt`Quiet for ${{ days: quietDays(todo, props.now) }} days`}
        </span>
        <Button
          size="xs"
          variant="ghost-muted"
          className="invisible group-hover:visible pointer-coarse:visible @max-md/todos:ml-auto"
          onClick={props.onRestore}
        >
          <Undo2Icon />
          <T>Put back</T>
        </Button>
      </>
    );
  } else {
    trailing = (
      <>
        {snoozed !== null ? (
          <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap text-muted-foreground text-xs">
            <ClockIcon className="size-3.5" />
            {snoozed}
          </span>
        ) : null}
        <span className="max-w-32 truncate text-muted-foreground text-xs @max-md/todos:empty:hidden">
          {people}
        </span>
        <button
          type="button"
          aria-label={todo.tier === "hi" ? gt`Not important` : gt`Mark important`}
          disabled={props.readOnly}
          className={cn(
            "grid size-6 place-items-center rounded-md enabled:hover:bg-accent @max-md/todos:order-last @max-md/todos:ml-auto @max-md/todos:shrink-0",
            todo.tier === "hi"
              ? "text-warning"
              : props.readOnly
                ? "invisible"
                : "text-muted-foreground opacity-0 group-hover:opacity-60 pointer-coarse:opacity-60",
          )}
          onClick={props.onToggleFlag}
        >
          <FlagIcon className="size-3.5" />
        </button>
        <span
          className={cn(
            "w-24 shrink-0 text-right text-xs tabular-nums @max-md/todos:w-auto @max-md/todos:empty:hidden",
            rolled ? "text-warning" : "text-muted-foreground",
          )}
        >
          {todo.due === null
            ? ""
            : rolled
              ? gt`Was due ${{ date: todo.due.date.slice(5) }}`
              : dueLabel(todo.due, props.now, props.weekdays)}
        </span>
      </>
    );
  }
  return (
    <div
      className={cn(
        "group flex items-center gap-3 border-b px-3 py-2.5 last:border-b-0 hover:bg-accent/40",
        hasDetails && "@max-md/todos:flex-wrap @max-md/todos:gap-y-1",
        props.selected && "bg-accent/60",
      )}
    >
      <button
        type="button"
        aria-label={todo.done ? gt`Mark not done` : gt`Mark done`}
        disabled={props.readOnly}
        className={cn(
          "size-4.5 shrink-0 rounded-full border-2 border-input enabled:hover:border-foreground",
          todo.done && "border-success bg-success",
          props.readOnly && "opacity-50",
        )}
        onClick={props.onToggleDone}
      />
      <button
        type="button"
        className={cn(
          "min-w-0 flex-1 truncate text-left text-sm",
          todo.done && "text-muted-foreground line-through",
        )}
        onClick={props.onSelect}
      >
        {todo.newsAt !== undefined && !todo.done ? (
          <span
            role="img"
            aria-label={gt`New updates`}
            className="mr-1.5 inline-block size-1.5 rounded-full bg-primary align-middle"
          />
        ) : null}
        {todo.title}
      </button>
      <div
        className={cn(
          "contents",
          hasDetails &&
            "@max-md/todos:flex @max-md/todos:min-w-0 @max-md/todos:basis-full @max-md/todos:items-center @max-md/todos:gap-2 @max-md/todos:pl-7.5",
        )}
      >
        {trailing}
      </div>
    </div>
  );
}

/** "今天" for today, "12-04" for other days. */
function dayStamp(iso: string, now: Date, today: string) {
  const at = new Date(iso);
  if (at.toDateString() === now.toDateString()) return today;
  return `${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
}
