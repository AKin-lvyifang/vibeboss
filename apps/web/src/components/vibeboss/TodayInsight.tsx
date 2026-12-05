import { AsyncResult } from "effect/reactivity";
import type {
  EnvironmentId,
  VibeBossTodayInsight,
  VibeBossTodayInsightLine,
  VibeBossTodayInsightSchedule,
  VibeBossTodayInsights,
  VibeBossTodayState,
  VibeBossTodayTodo,
  VibeBossTodayTodoPatch,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import {
  AlarmClockIcon,
  BotIcon,
  CircleAlertIcon,
  MessageSquareIcon,
  RefreshCwIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { GroupReadingButton } from "./TodayGroups";
import { TodayModelRow, useTodayModelName } from "./TodayModel";
import { TodayTodoDetail, useWeekdays } from "./TodayTodoDetail";
import { isoDate, parseDate } from "./todayWeek";

const POLL_MS = 3000;
const SEEN_KEY = "vibeboss.today.insightSeen";

const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
const plain = (text: string) => text.replace(/!\[[^\]]*\]\([^)]*\)/g, "").trim();

/** The last report day the user opened, so the tab can mark a newer one. */
export function useInsightSeen() {
  const [seen, setSeen] = useState(() => {
    try {
      return localStorage.getItem(SEEN_KEY) ?? "";
    } catch {
      return "";
    }
  });
  const markSeen = (date: string) => {
    if (date <= seen) return;
    setSeen(date);
    try {
      localStorage.setItem(SEEN_KEY, date);
    } catch {
      // A blocked storage only means the mark comes back next time.
    }
  };
  return { seen, markSeen };
}

export function TodayInsight(props: {
  readonly environmentId: EnvironmentId;
  readonly state: VibeBossTodayState;
  readonly refreshState: () => void;
  readonly detailHidden: boolean;
  readonly onDetailOpen: () => void;
  readonly onOpenGroups: () => void;
  readonly onLogin: () => void;
  readonly onOpenMeetings: () => void;
  readonly onSeen: (date: string) => void;
}) {
  const gt = useGT();
  const weekdays = useWeekdays();
  const { environmentId, state } = props;
  const [now] = useState(() => new Date());
  const today = isoDate(now);
  const [date, setDate] = useState(today);
  const [panel, setPanel] = useState<"schedule" | string | null>(null);
  const query = useEnvironmentQuery(
    vibeBossEnvironment.todayInsights({ environmentId, input: { date } }),
  );
  const data = query.data ?? null;
  const { refresh } = query;
  const generate = useAtomCommand(vibeBossEnvironment.generateTodayInsight);
  const update = useAtomCommand(vibeBossEnvironment.updateToday);
  const running = data?.running ?? null;
  const report = data?.report?.date === date ? data.report : null;
  const { onSeen, refreshState } = props;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the server writes the report in the background; poll until it ends
  useEffect(() => {
    if (running === null) return;
    const timer = setInterval(refresh, POLL_MS);
    return () => {
      clearInterval(timer);
      refresh();
      // A run re-judges the groups and may fall back to Auto; the shared toolbar reads both.
      refreshState();
    };
  }, [running, refresh, refreshState]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- remembers in browser storage that the newest report was opened
  useEffect(() => {
    if (report !== null) onSeen(report.date);
  }, [report, onSeen]);

  const days = dayRange(
    [...(data?.days ?? []), ...(data?.pendingDays ?? []), ...(running?.date ? [running.date] : [])],
    today,
  );
  const todos = new Map(state.todos.map((todo) => [todo.id, todo]));
  const selected = panel !== null && panel !== "schedule" ? (todos.get(panel) ?? null) : null;
  const openTodo = (id: string) => {
    props.onDetailOpen();
    setPanel(panel === id && !props.detailHidden ? null : id);
  };
  const runningHere = running !== null && (running.date ?? today) === date;
  const runGenerate = async () => {
    // A shown report is rewritten for its own day. An empty today goes as null so the server's
    // own day wins across time zones and midnight.
    const asked = report === null && date === today ? null : date;
    const result = await generate({ environmentId, input: { date: asked } });
    // The server may already be on the next day; follow the day it is actually writing.
    const written = AsyncResult.isSuccess(result) ? result.value.running?.date : undefined;
    if (written !== undefined && written !== date) setDate(written);
    refresh();
  };
  const patch = async (todo: VibeBossTodayTodo, next: VibeBossTodayTodoPatch) => {
    await update({ environmentId, input: { id: todo.id, patch: next } });
    props.refreshState();
  };
  const dayLabel = (day: string) => {
    const at = parseDate(day);
    return { date: day.slice(5), weekday: weekdays[(at.getDay() + 6) % 7] ?? "" };
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <div className="scrollbar-gutter-both min-h-0 min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto grid w-full max-w-4xl grid-cols-[120px_minmax(0,1fr)] gap-8 px-6 py-6 max-md:grid-cols-1">
          <nav className="flex flex-col gap-0.5 self-start max-md:flex-row max-md:overflow-x-auto md:sticky md:top-0">
            {days.map((day) => {
              const label = dayLabel(day);
              return (
                <button
                  key={day}
                  type="button"
                  className={cn(
                    "flex items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-left text-muted-foreground text-sm hover:bg-accent",
                    day === date && "bg-accent font-medium text-foreground",
                  )}
                  onClick={() => setDate(day)}
                >
                  <span className="tabular-nums">{label.date}</span>
                  <span className="font-normal text-xs">{label.weekday}</span>
                </button>
              );
            })}
          </nav>
          <article className="min-w-0 max-w-2xl text-sm leading-7">
            <header className="flex items-start gap-3 border-b pb-3.5">
              <div className="min-w-0 flex-1">
                <h2 className="font-semibold text-xl leading-tight">
                  {gt`${{ month: parseDate(date).getMonth() + 1 }}/${{ day: parseDate(date).getDate() }} work insight`}
                </h2>
                {report !== null ? (
                  <p className="mt-1 text-muted-foreground text-xs">
                    <T>
                      Doubao Work · written at <Var>{clock(report.generatedAt)}</Var> · read{" "}
                      <Var>{report.read.messages}</Var> Lark messages,{" "}
                      <Var>{report.read.todos}</Var> to-dos, <Var>{report.read.meetings}</Var>{" "}
                      meetings
                    </T>
                  </p>
                ) : null}
                {report !== null && !runningHere && data?.lastError ? (
                  <p className="mt-1 flex items-center gap-1.5 text-destructive text-xs">
                    <CircleAlertIcon className="size-3.5" />
                    {data.lastError}
                  </p>
                ) : null}
              </div>
              {/* Shared settings, so they stay whichever day is open. */}
              {data !== null ? (
                <>
                  <ScheduleButton
                    schedule={data.schedule}
                    model={state.model}
                    onClick={() => {
                      props.onDetailOpen();
                      setPanel(panel === "schedule" && !props.detailHidden ? null : "schedule");
                    }}
                  />
                  <GroupReadingButton
                    summary={state.groupSummary}
                    onClick={() => {
                      setPanel(null);
                      props.onOpenGroups();
                    }}
                  />
                </>
              ) : null}
              {report !== null && running === null && canRun(state) ? (
                <Button size="sm" variant="outline" onClick={() => void runGenerate()}>
                  <RefreshCwIcon />
                  <T>Regenerate</T>
                </Button>
              ) : null}
            </header>
            {runningHere || report === null ? (
              <TodayStatus
                data={data}
                state={state}
                today={date === today}
                busy={running !== null && !runningHere}
                onGenerate={() => void runGenerate()}
                onLogin={props.onLogin}
              />
            ) : report !== null ? (
              <Report
                report={report}
                todos={todos}
                selectedId={selected?.id ?? null}
                onTodo={openTodo}
                onMeetings={props.onOpenMeetings}
              />
            ) : null}
          </article>
        </div>
      </div>
      {!props.detailHidden && panel === "schedule" && data !== null ? (
        <SchedulePanel
          environmentId={environmentId}
          schedule={data.schedule}
          state={state}
          onSaved={refresh}
          onModelSaved={props.refreshState}
          onClose={() => setPanel(null)}
        />
      ) : null}
      {!props.detailHidden && selected !== null ? (
        <TodayTodoDetail
          key={selected.id}
          todo={selected}
          projects={state.projects}
          now={now}
          readOnly={false}
          onPatch={(next) => void patch(selected, next)}
          onClose={() => setPanel(null)}
        />
      ) : null}
    </div>
  );
}

/** Every day from the oldest report to the newest of today and the reports, newest first. */
function dayRange(reportDays: ReadonlyArray<string>, today: string) {
  const oldest = reportDays.reduce((min, day) => (day < min ? day : min), today);
  const newest = reportDays.reduce((max, day) => (day > max ? day : max), today);
  const days: Array<string> = [];
  for (const at = parseDate(newest); isoDate(at) >= oldest; at.setDate(at.getDate() - 1)) {
    days.push(isoDate(at));
  }
  return days;
}

const canRun = (state: VibeBossTodayState) =>
  state.agent.installed && state.agent.added && state.agent.signedIn;

function ScheduleButton(props: {
  readonly schedule: VibeBossTodayInsightSchedule;
  readonly model: VibeBossTodayState["model"];
  readonly onClick: () => void;
}) {
  const gt = useGT();
  const { schedule } = props;
  const model = useTodayModelName(props.model);
  const when = !schedule.enabled
    ? gt`Paused`
    : schedule.days === "workdays"
      ? gt`Workdays ${{ time: schedule.time }}`
      : gt`Every day ${{ time: schedule.time }}`;
  return (
    <Button size="sm" variant="ghost-muted" className="min-w-0 shrink" onClick={props.onClick}>
      <AlarmClockIcon />
      <span className="truncate">{gt`${{ when }} · ${{ model }}`}</span>
    </Button>
  );
}

function TodayStatus(props: {
  readonly data: VibeBossTodayInsights | null;
  readonly state: VibeBossTodayState;
  /** Today shows the schedule; a past day just offers to write it. */
  readonly today: boolean;
  /** Another day's report is being written; only one runs at a time. */
  readonly busy: boolean;
  readonly onGenerate: () => void;
  readonly onLogin: () => void;
}) {
  const gt = useGT();
  const { data, state } = props;
  const box = (children: React.ReactNode) => (
    <div className="mt-10 flex flex-col items-center gap-3 text-center text-muted-foreground">
      {children}
    </div>
  );
  if (data === null) return box(<Spinner />);
  if (data.running !== null && !props.busy) {
    return box(
      <span className="flex items-center gap-2">
        <Spinner className="size-4" />
        {data.running.phase === "fetching"
          ? gt`Reading Lark messages`
          : data.running.step !== undefined
            ? gt`Processing batch ${{ step: data.running.step }}`
            : gt`Writing the report`}
      </span>,
    );
  }
  if (!state.agent.installed) {
    return box(<T>Install Doubao Work and sign in: it writes this report every day.</T>);
  }
  if (!state.agent.added) {
    return box(
      <>
        <T>The report is written by Doubao Work. Add it in providers first.</T>
        <Button
          size="sm"
          variant="outline"
          render={<Link to="/settings/providers" search={{ add: "doubao" }} />}
        >
          <T>Add Doubao Work in providers</T>
        </Button>
      </>,
    );
  }
  if (!state.agent.signedIn) {
    return box(
      <Button size="sm" variant="outline" onClick={props.onLogin}>
        <CircleAlertIcon className="text-warning" />
        <T>Doubao Work is signed out</T>
      </Button>,
    );
  }
  const { schedule } = data;
  return box(
    <>
      {data.lastError !== null ? (
        <span className="flex items-center gap-1.5 text-destructive">
          <CircleAlertIcon className="size-4" />
          {data.lastError}
        </span>
      ) : !props.today ? (
        <T>No report this day.</T>
      ) : schedule.enabled ? (
        <T>
          Written at <Var>{schedule.time}</Var>
        </T>
      ) : null}
      <Button size="sm" variant="outline" disabled={props.busy} onClick={props.onGenerate}>
        <RefreshCwIcon />
        {data.lastError !== null ? gt`Retry` : gt`Generate now`}
      </Button>
    </>,
  );
}

function Section(props: { readonly title: string; readonly children: React.ReactNode }) {
  return (
    <section>
      <h3 className="mt-6 mb-1.5 font-semibold text-destructive text-sm">{props.title}</h3>
      {props.children}
    </section>
  );
}

function Report(props: {
  readonly report: VibeBossTodayInsight;
  readonly todos: ReadonlyMap<string, VibeBossTodayTodo>;
  readonly selectedId: string | null;
  readonly onTodo: (id: string) => void;
  readonly onMeetings: () => void;
}) {
  const gt = useGT();
  const { report, todos } = props;
  const monday = parseDate(report.date).getDay() === 1;
  const todoLink = (id: string | null, title: string) => {
    const todo = id === null ? undefined : todos.get(id);
    if (todo === undefined) return <span>{title}</span>;
    return (
      <button
        type="button"
        className={cn(
          "text-left underline decoration-input underline-offset-4 hover:decoration-foreground",
          todo.done && "text-muted-foreground line-through",
          props.selectedId === todo.id && "decoration-foreground",
        )}
        onClick={() => props.onTodo(todo.id)}
      >
        {todo.title}
      </button>
    );
  };
  const joined = (items: ReadonlyArray<{ todoId: string; title: string }>) =>
    items.map((item, index) => (
      <span key={item.todoId}>
        {index > 0 ? "、" : null}
        {todoLink(item.todoId, item.title)}
      </span>
    ));
  const quote = (line: VibeBossTodayInsightLine) =>
    line.messages.slice(0, 1).map((message) => (
      <a
        key={message.id}
        href={message.link || undefined}
        target="_blank"
        rel="noreferrer"
        className="my-2 block rounded-md border-input border-l-3 bg-accent px-3 py-2 hover:border-muted-foreground"
      >
        <span className="flex items-center gap-1.5 text-muted-foreground text-xs">
          <MessageSquareIcon className="size-3.5 shrink-0" />
          <span className="min-w-0 truncate">
            {message.sender} · {message.chat}
          </span>
          <span className="shrink-0 tabular-nums">{message.at.slice(5, 16)}</span>
        </span>
        <span className="line-clamp-3">{plain(message.text)}</span>
      </a>
    ));
  const watching =
    report.clashes.length + report.overdue.length + report.stalled.length + report.risks.length;

  return (
    <div>
      {report.lead !== "" ? (
        <Section title={gt`In one line`}>
          <p className="text-base">{report.lead}</p>
        </Section>
      ) : null}
      {report.focus.length > 0 ? (
        <Section title={gt`Watch today`}>
          <ol className="list-decimal space-y-1.5 pl-5">
            {report.focus.map((line) => (
              <li key={line.todoId ?? line.text}>
                {todoLink(line.todoId, line.title)}
                {gt`: ${{ text: line.text }}`}
              </li>
            ))}
          </ol>
        </Section>
      ) : null}
      {report.replies.length > 0 ? (
        <Section title={gt`Waiting for your reply`}>
          {report.replies.map((line) => (
            <div key={line.messages[0]?.id ?? line.text}>
              <p>{line.text}</p>
              {quote(line)}
            </div>
          ))}
        </Section>
      ) : null}
      {watching > 0 ? (
        <Section title={gt`Watch out`}>
          {report.clashes.map((clash) => (
            <p key={clash.start} className="mb-2">
              <button
                type="button"
                className="text-left underline decoration-input underline-offset-4 hover:decoration-foreground"
                onClick={props.onMeetings}
              >
                {gt`Meetings clash at ${{ time: clash.start }}: ${{ titles: clash.titles.join("、") }}`}
              </button>
            </p>
          ))}
          {report.overdue.length > 0 ? (
            <p className="mb-2">
              <b className="font-semibold">
                <T>Overdue.</T>
              </b>{" "}
              {joined(report.overdue)}
            </p>
          ) : null}
          {report.stalled.length > 0 ? (
            <p className="mb-2">
              <b className="font-semibold">
                <T>Not moving for days.</T>
              </b>{" "}
              {joined(report.stalled)}
            </p>
          ) : null}
          {report.risks.map((line) => (
            <div
              key={line.text}
              className="my-2 rounded-md border-warning border-l-3 bg-warning/10 px-3 py-2"
            >
              <span className="flex items-center gap-1.5 text-muted-foreground text-xs">
                <TriangleAlertIcon className="size-3.5 text-warning" />
                {line.todoId !== null ? todoLink(line.todoId, line.title) : null}
              </span>
              {line.text}
            </div>
          ))}
        </Section>
      ) : null}
      {report.updates.length > 0 ? (
        <Section title={gt`Updates for you`}>
          <ul className="list-disc space-y-1.5 pl-5">
            {report.updates.map((line) => {
              const first = line.messages[0];
              return (
                <li key={line.text}>
                  {line.text}
                  {first !== undefined ? (
                    <a
                      href={first.link || undefined}
                      target="_blank"
                      rel="noreferrer"
                      className="ml-1 text-muted-foreground tabular-nums hover:text-foreground"
                    >
                      {first.at.slice(11, 16)}
                    </a>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </Section>
      ) : null}
      <Section title={monday ? gt`Done since Friday` : gt`Done yesterday`}>
        <p>
          {gt`${{ count: report.done.length }} checked off. This week: ${{ done: report.week.done }} done, ${{ open: report.week.open }} left.`}
        </p>
        {report.done.length > 0 ? (
          <table className="mt-1 w-full text-left">
            <tbody>
              {report.done.map((item) => (
                <tr key={`${item.at}-${item.title}`} className="border-b">
                  <td className="w-16 py-1.5 text-muted-foreground tabular-nums">
                    {clock(item.at)}
                  </td>
                  <td className="py-1.5">{item.title}</td>
                  <td className="py-1.5 text-right text-muted-foreground">
                    {item.people.join("、")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </Section>
      {report.advice.length > 0 ? (
        <Section title={gt`Suggestions`}>
          <ul className="list-disc space-y-1.5 pl-5">
            {report.advice.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </Section>
      ) : null}
      {report.gaps.length > 0 ? (
        <p className="mt-5 text-muted-foreground text-xs">
          <T>
            Couldn't read: <Var>{report.gaps.join("; ")}</Var>. Check these in Lark yourself.
          </T>
        </p>
      ) : null}
      <p className="mt-6 flex items-center gap-1.5 border-t pt-3 text-muted-foreground text-xs">
        <BotIcon className="size-3.5" />
        <T>
          Doubao Work · took <Var>{Math.max(1, Math.round(report.durationMs / 1000))}</Var>s · from
          Lark chats, to-dos and meetings
        </T>
      </p>
    </div>
  );
}

function SchedulePanel(props: {
  readonly environmentId: EnvironmentId;
  readonly schedule: VibeBossTodayInsightSchedule;
  readonly state: VibeBossTodayState;
  readonly onSaved: () => void;
  readonly onModelSaved: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const save = useAtomCommand(vibeBossEnvironment.setTodayInsightSchedule);
  const { schedule } = props;
  const change = async (next: Partial<VibeBossTodayInsightSchedule>) => {
    await save({ environmentId: props.environmentId, input: { ...schedule, ...next } });
    props.onSaved();
  };
  return (
    <aside className="flex w-[340px] shrink-0 flex-col border-l bg-background">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b pr-2 pl-4">
        <h2 className="min-w-0 flex-1 truncate font-medium text-sm">{gt`Insight settings`}</h2>
        <Button size="icon-sm" variant="ghost" aria-label={gt`Close`} onClick={props.onClose}>
          <XIcon />
        </Button>
      </div>
      <div className="flex flex-col divide-y px-4 text-sm">
        <div className="flex h-12 items-center justify-between gap-3">
          <Label htmlFor="today-insight-enabled">
            <T>Write automatically</T>
          </Label>
          <Switch
            id="today-insight-enabled"
            checked={schedule.enabled}
            onCheckedChange={(enabled) => void change({ enabled })}
          />
        </div>
        <div className="flex h-12 items-center justify-between gap-3">
          <span>
            <T>Time</T>
          </span>
          <Input
            nativeInput
            size="sm"
            type="time"
            className="w-28"
            aria-label={gt({ context: "time of day" })`Time`}
            value={schedule.time}
            onChange={(event) => {
              if (/^\d{2}:\d{2}$/.test(event.target.value)) {
                void change({ time: event.target.value });
              }
            }}
          />
        </div>
        <div className="flex h-12 items-center justify-between gap-3">
          <span>
            <T>Repeat</T>
          </span>
          <ToggleGroup
            aria-label={gt`Repeat`}
            value={[schedule.days]}
            onValueChange={(next) => {
              if (next[0] === "workdays" || next[0] === "daily") void change({ days: next[0] });
            }}
          >
            <Toggle value="workdays">
              <T>Workdays</T>
            </Toggle>
            <Toggle value="daily">
              <T>Every day</T>
            </Toggle>
          </ToggleGroup>
        </div>
        <TodayModelRow
          environmentId={props.environmentId}
          state={props.state}
          onSaved={props.onModelSaved}
        />
      </div>
    </aside>
  );
}
