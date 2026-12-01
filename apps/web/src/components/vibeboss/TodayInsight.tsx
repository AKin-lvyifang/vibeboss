import type {
  EnvironmentId,
  VibeBossTodayInsight,
  VibeBossTodayInsights,
  VibeBossTodayState,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import {
  AlarmClockIcon,
  CircleAlertIcon,
  ExternalLinkIcon,
  MessageSquareIcon,
  NotebookPenIcon,
  RefreshCwIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { useWeekdays } from "./TodayTodoDetail";
import { dueLabel, isoDate, parseDate, weekStart } from "./todayWeek";

const POLL_MS = 3000;

/** The daily work insight: a short brief the Lark agent writes on workdays, one per day. */
export function TodayInsight(props: {
  readonly environmentId: EnvironmentId;
  readonly state: VibeBossTodayState;
  readonly now: Date;
  readonly onLogin: () => void;
  /** The "add Doubao Work in providers" button, shared with the to-do list. */
  readonly addDoubao: React.ReactNode;
}) {
  const gt = useGT();
  const weekdays = useWeekdays();
  const { environmentId, now } = props;
  const [picked, setPicked] = useState<string | null>(null);
  const query = useEnvironmentQuery(
    vibeBossEnvironment.todayInsights({ environmentId, input: { date: picked } }),
  );
  const generate = useAtomCommand(vibeBossEnvironment.generateTodayInsight);
  const data = query.data ?? null;
  const { refresh } = query;
  const running = data?.running ?? false;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the server writes the insight in the background; poll until it ends
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(refresh, POLL_MS);
    return () => {
      clearInterval(timer);
      refresh();
    };
  }, [running, refresh]);

  if (data === null) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <Spinner />
      </div>
    );
  }

  const date = picked ?? data.today;
  const isToday = date === data.today;
  const dates = [...new Set([data.today, ...data.dates])].toSorted((a, b) => b.localeCompare(a));
  const thisWeek = isoDate(weekStart(now, 0));
  const lastWeek = isoDate(weekStart(now, -1));
  const groups = [
    { label: gt("This week"), dates: dates.filter((day) => day >= thisWeek) },
    { label: gt("Last week"), dates: dates.filter((day) => day < thisWeek && day >= lastWeek) },
    { label: gt("Earlier"), dates: dates.filter((day) => day < lastWeek) },
  ].filter((group) => group.dates.length > 0);

  const run = async () => {
    const result = await generate({ environmentId, input: {} });
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: gt("Couldn't write the work insight") });
    }
    refresh();
  };

  const dayTitle = parseDate(date).toLocaleDateString(undefined, {
    month: "long",
    day: "numeric",
  });

  return (
    <div className="flex min-h-0 flex-1">
      <nav
        aria-label={gt("Work insight days")}
        className="hidden w-52 shrink-0 flex-col gap-4 overflow-y-auto px-3 py-6 md:flex"
      >
        {groups.map((group) => (
          <div key={group.label} className="flex flex-col gap-0.5">
            <div className="px-3 pb-1 text-muted-foreground text-xs">{group.label}</div>
            {group.dates.map((day) => (
              <button
                key={day}
                type="button"
                aria-current={day === date}
                className={cn(
                  "flex items-center justify-between rounded-md px-3 py-1.5 text-left text-muted-foreground text-sm tabular-nums hover:bg-accent/50",
                  day === date && "bg-accent font-medium text-foreground",
                )}
                onClick={() => setPicked(day === data.today ? null : day)}
              >
                {day.slice(5)}
                <span className="font-normal text-xs">
                  {weekdays[(parseDate(day).getDay() + 6) % 7]}
                </span>
              </button>
            ))}
          </div>
        ))}
      </nav>
      <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 py-6">
          <header className="flex flex-col gap-2 border-b pb-4">
            <div className="flex items-center gap-3">
              <h2 className="min-w-0 flex-1 truncate font-semibold text-xl">
                {gt("{date} work insight", { date: dayTitle })}
              </h2>
              <span className="flex shrink-0 items-center gap-1.5 text-muted-foreground text-xs tabular-nums">
                <AlarmClockIcon className="size-3.5" />
                {gt("Workdays {time}", { time: data.dailyAt })}
              </span>
              {isToday && data.insight !== null ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={running || !props.state.agent.signedIn}
                  onClick={() => void run()}
                >
                  {running ? <Spinner className="size-3.5" /> : <RefreshCwIcon />}
                  {running ? gt("Writing") : gt("Write again")}
                </Button>
              ) : null}
            </div>
            {data.insight !== null ? (
              <p className="text-muted-foreground text-xs">
                {gt(
                  "Doubao Work · written at {time} · read {messages} Lark messages, {todos} to-dos, {meetings} meetings",
                  {
                    time: new Date(data.insight.generatedAt).toLocaleTimeString(undefined, {
                      hour: "2-digit",
                      minute: "2-digit",
                    }),
                    messages: data.insight.counts.messages,
                    todos: data.insight.counts.todos,
                    meetings: data.insight.counts.meetings,
                  },
                )}
              </p>
            ) : null}
            {isToday && data.insight !== null && data.error !== null ? (
              <p className="flex items-center gap-1.5 text-destructive text-xs">
                <CircleAlertIcon className="size-3.5 shrink-0" />
                {gt("Writing again failed: {error}", { error: data.error })}
              </p>
            ) : null}
          </header>
          {data.insight !== null ? (
            <InsightBody insight={data.insight} now={now} weekdays={weekdays} />
          ) : (
            <NoInsight
              data={data}
              isToday={isToday}
              state={props.state}
              onGenerate={() => void run()}
              onLogin={props.onLogin}
              addDoubao={props.addDoubao}
            />
          )}
        </div>
      </div>
    </div>
  );
}

function NoInsight(props: {
  readonly data: VibeBossTodayInsights;
  readonly isToday: boolean;
  readonly state: VibeBossTodayState;
  readonly onGenerate: () => void;
  readonly onLogin: () => void;
  readonly addDoubao: React.ReactNode;
}) {
  const gt = useGT();
  const { agent } = props.state;
  const { data } = props;
  return (
    <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed px-6 py-12 text-center text-muted-foreground text-sm">
      {!props.isToday ? (
        <T>No work insight was written for this day.</T>
      ) : !agent.installed ? (
        <T>
          Install Doubao Work and sign in: on workdays it reads your Lark chats, to-dos and meetings
          and writes what matters today.
        </T>
      ) : !agent.added ? (
        <>
          <T>The work insight is written by Doubao Work. Add it in providers first.</T>
          {props.addDoubao}
        </>
      ) : data.running ? (
        <>
          <Spinner />
          <T>Reading Lark, to-dos and meetings. This takes a minute or two.</T>
        </>
      ) : !agent.signedIn ? (
        <>
          <CircleAlertIcon className="size-5 text-warning" />
          <T>Doubao Work is signed out, so today's work insight wasn't written.</T>
          <Button size="sm" variant="outline" onClick={props.onLogin}>
            <T>Sign in to Doubao Work</T>
          </Button>
        </>
      ) : data.error !== null ? (
        <>
          <CircleAlertIcon className="size-5 text-destructive" />
          <span className="text-destructive">{data.error}</span>
          <Button size="sm" variant="outline" onClick={props.onGenerate}>
            <RefreshCwIcon />
            <T>Try again</T>
          </Button>
        </>
      ) : (
        <>
          <NotebookPenIcon className="size-5" />
          {gt(
            "Today''s work insight isn''t written yet. It is written on workdays at {time}, or you can write it now.",
            { time: data.dailyAt },
          )}
          <Button size="sm" variant="outline" onClick={props.onGenerate}>
            <NotebookPenIcon />
            <T>Write now</T>
          </Button>
        </>
      )}
    </div>
  );
}

function Section(props: { readonly title: string; readonly children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h3 className="font-semibold text-destructive text-sm">{props.title}</h3>
      {props.children}
    </section>
  );
}

function InsightBody(props: {
  readonly insight: VibeBossTodayInsight;
  readonly now: Date;
  readonly weekdays: ReadonlyArray<string>;
}) {
  const gt = useGT();
  const { insight } = props;
  return (
    <>
      <Section title={gt("In one line")}>
        <p className="font-medium text-base leading-relaxed">{insight.summary}</p>
      </Section>
      {insight.focus.length > 0 ? (
        <Section title={gt("Watch today")}>
          <ol className="flex list-decimal flex-col gap-2 pl-5 text-sm leading-relaxed">
            {insight.focus.map((item) => (
              <li key={item.title}>
                <span className="font-medium">{item.title}</span>
                {item.note === "" ? null : <span className="ml-2">{item.note}</span>}
                {item.due === null ? null : (
                  <span className="ml-2 text-muted-foreground text-xs tabular-nums">
                    {dueLabel(item.due, props.now, props.weekdays)}
                  </span>
                )}
              </li>
            ))}
          </ol>
        </Section>
      ) : null}
      {insight.waiting.length > 0 ? (
        <Section title={gt("Waiting for your reply")}>
          {insight.waitingLead === "" ? null : (
            <p className="text-sm leading-relaxed">{insight.waitingLead}</p>
          )}
          {insight.waiting.map((message) => (
            <div
              key={message.id}
              className="flex flex-col gap-2 rounded-lg border-muted-foreground/30 border-l-4 bg-muted/50 p-3"
            >
              <div className="flex items-center gap-2 rounded-md border bg-card px-3 py-2 text-muted-foreground text-xs">
                <MessageSquareIcon className="size-3.5 shrink-0" />
                <span className="min-w-0 flex-1 truncate tabular-nums">
                  {[message.sender, message.chat, message.at].filter(Boolean).join(" · ")}
                </span>
                {message.link === "" ? null : (
                  <a
                    href={message.link}
                    target="_blank"
                    rel="noreferrer"
                    className="flex shrink-0 items-center gap-1 hover:text-foreground"
                  >
                    <ExternalLinkIcon className="size-3" />
                    <T>Open in Lark</T>
                  </a>
                )}
              </div>
              <p className="whitespace-pre-wrap break-words text-sm">{message.text}</p>
            </div>
          ))}
        </Section>
      ) : null}
      {insight.notes.length > 0 || insight.risks.length > 0 ? (
        <Section title={gt("Watch out")}>
          {insight.notes.map((note) => (
            <p key={note.lead + note.text} className="text-sm leading-relaxed">
              {note.lead === "" ? null : <b className="font-semibold">{note.lead}</b>}
              {note.text}
            </p>
          ))}
          {insight.risks.map((risk) => (
            <div
              key={risk.lead + risk.text}
              className="flex flex-col gap-2 rounded-lg border-warning border-l-4 bg-warning/10 p-3"
            >
              <div className="flex items-center gap-2 rounded-md border bg-card px-3 py-2 text-muted-foreground text-xs">
                <TriangleAlertIcon className="size-3.5 shrink-0" />
                <span className="min-w-0 flex-1 truncate">{risk.lead}</span>
              </div>
              <p className="text-sm">{risk.text}</p>
            </div>
          ))}
        </Section>
      ) : null}
    </>
  );
}
