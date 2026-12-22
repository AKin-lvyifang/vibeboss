import type { EnvironmentId, VibeBossTodayMeeting, VibeBossTodayTier } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import {
  BookmarkIcon,
  CalendarXIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  FlagIcon,
  MapPinIcon,
  MinusIcon,
  UserIcon,
  UsersIcon,
  VideoIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { TodayMacAccess } from "./TodayMacAccess";
import { useWeekdays } from "./TodayTodoDetail";
import { isoDate, weekStart } from "./todayWeek";

const DAY = 86_400_000;
const pad = (value: number) => String(value).padStart(2, "0");
const clock = (iso: string) => {
  const date = new Date(iso);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
};
const localDay = (iso: string) => isoDate(new Date(iso));

const TIER_RAIL = {
  hi: "bg-warning",
  mid: "bg-primary/50",
  lo: "bg-border",
} as const;

export function TodayMeetings(props: {
  readonly environmentId: EnvironmentId;
  readonly now: Date;
  readonly detailHidden: boolean;
  readonly onDetailOpen: () => void;
}) {
  const gt = useGT();
  const weekdays = useWeekdays();
  const { environmentId, now } = props;
  const [mode, setMode] = useState<"day" | "week">("day");
  const [day, setDay] = useState(() => isoDate(now));
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const start = weekStart(new Date(`${day}T00:00:00`), 0);
  const end = new Date(start.getTime() + 7 * DAY);
  const query = useEnvironmentQuery(
    vibeBossEnvironment.todayMeetings({
      environmentId,
      input: { from: start.toISOString(), to: end.toISOString() },
    }),
  );
  const setTier = useAtomCommand(vibeBossEnvironment.setTodayMeetingTier);
  const result = query.data;
  const meetings = result?.meetings ?? [];
  const selected = meetings.find((meeting) => meeting.id === selectedId) ?? null;

  const move = (step: number) => {
    const base = new Date(`${day}T00:00:00`);
    base.setDate(base.getDate() + step * (mode === "day" ? 1 : 7));
    setDay(isoDate(base));
  };
  const dayDate = new Date(`${day}T00:00:00`);
  const label =
    mode === "day"
      ? `${weekdays[(dayDate.getDay() + 6) % 7]} ${dayDate.getMonth() + 1}-${dayDate.getDate()}`
      : `${start.getMonth() + 1}-${start.getDate()} ~ ${new Date(end.getTime() - DAY).getMonth() + 1}-${new Date(end.getTime() - DAY).getDate()}`;

  const changeTier = async (meeting: VibeBossTodayMeeting, tier: VibeBossTodayTier) => {
    await setTier({ environmentId, input: { title: meeting.title, tier } });
    query.refresh();
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <div className="scrollbar-gutter-both min-h-0 min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-5 px-6 py-6">
          <div className="flex items-center gap-1">
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={gt`Previous`}
              onClick={() => move(-1)}
            >
              <ChevronLeftIcon />
            </Button>
            <span className="min-w-28 text-center font-medium text-sm tabular-nums">{label}</span>
            <Button size="icon-sm" variant="ghost" aria-label={gt`Next`} onClick={() => move(1)}>
              <ChevronRightIcon />
            </Button>
            {day !== isoDate(now) ? (
              <Button size="sm" variant="ghost" onClick={() => setDay(isoDate(now))}>
                <T>Today</T>
              </Button>
            ) : null}
            <span className="flex-1" />
            <ToggleGroup
              aria-label={gt`View`}
              value={[mode]}
              onValueChange={(next) => {
                if (next[0] === "day" || next[0] === "week") setMode(next[0]);
              }}
            >
              <Toggle value="day">
                <T>Day</T>
              </Toggle>
              <Toggle value="week">
                <T>Week</T>
              </Toggle>
            </ToggleGroup>
          </div>
          {result?.status === "ok" && !result.connected ? (
            <TodayMacAccess
              environmentId={environmentId}
              pane="accounts"
              onRecheck={query.refresh}
            />
          ) : null}
          {result === undefined || result === null ? (
            <div className="flex justify-center py-12">
              <Spinner />
            </div>
          ) : result.status === "denied" ? (
            <TodayMacAccess
              environmentId={environmentId}
              pane="calendars"
              onRecheck={query.refresh}
            />
          ) : result.status !== "ok" ? (
            <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed px-6 py-12 text-center text-muted-foreground text-sm">
              <CalendarXIcon className="size-5" />
              <T>Schedules only support the Mac calendar for now.</T>
            </div>
          ) : mode === "day" ? (
            <DayList
              meetings={meetings.filter((meeting) => localDay(meeting.start) === day)}
              now={now}
              isToday={day === isoDate(now)}
              selectedId={selectedId}
              onSelect={(id) => {
                props.onDetailOpen();
                setSelectedId(id === selectedId && !props.detailHidden ? null : id);
              }}
            />
          ) : (
            <WeekGrid
              start={start}
              meetings={meetings}
              weekdays={weekdays}
              today={isoDate(now)}
              selectedId={selectedId}
              onSelect={(id) => {
                props.onDetailOpen();
                setSelectedId(id === selectedId && !props.detailHidden ? null : id);
              }}
              onPickDay={(picked) => {
                setDay(picked);
                setMode("day");
              }}
            />
          )}
        </div>
      </div>
      {selected !== null && !props.detailHidden ? (
        <MeetingDetail
          key={selected.id}
          meeting={selected}
          weekdays={weekdays}
          onTier={(tier) => void changeTier(selected, tier)}
          onClose={() => setSelectedId(null)}
        />
      ) : null}
    </div>
  );
}

function DayList(props: {
  readonly meetings: ReadonlyArray<VibeBossTodayMeeting>;
  readonly now: Date;
  readonly isToday: boolean;
  readonly selectedId: string | null;
  readonly onSelect: (id: string) => void;
}) {
  if (props.meetings.length === 0) {
    return (
      <p className="rounded-lg border border-dashed px-6 py-12 text-center text-muted-foreground text-sm">
        <T>No meetings this day.</T>
      </p>
    );
  }
  const nowIndex = props.isToday
    ? props.meetings.findIndex((meeting) => new Date(meeting.start) > props.now)
    : -1;
  return (
    <div className="overflow-hidden rounded-lg border bg-card">
      {props.meetings.map((meeting, index) => (
        <div key={meeting.id}>
          {index === nowIndex ? <NowLine now={props.now} /> : null}
          <MeetingRow
            meeting={meeting}
            selected={meeting.id === props.selectedId}
            past={props.isToday && new Date(meeting.end) < props.now}
            onSelect={() => props.onSelect(meeting.id)}
          />
        </div>
      ))}
    </div>
  );
}

function NowLine(props: { readonly now: Date }) {
  return (
    <div className="flex items-center gap-2 px-3 py-0.5 text-warning text-xs tabular-nums">
      {pad(props.now.getHours())}:{pad(props.now.getMinutes())}
      <span className="h-px flex-1 bg-warning" />
    </div>
  );
}

function MeetingRow(props: {
  readonly meeting: VibeBossTodayMeeting;
  readonly selected: boolean;
  readonly past: boolean;
  readonly onSelect: () => void;
}) {
  const gt = useGT();
  const { meeting } = props;
  const status = meeting.canceled
    ? gt`Canceled`
    : meeting.myStatus === "declined"
      ? gt`Declined`
      : "";
  return (
    <button
      type="button"
      className={cn(
        "flex w-full items-center gap-3 border-b px-3 py-2.5 text-left last:border-b-0 hover:bg-accent/40",
        props.selected && "bg-accent/60",
        (props.past || meeting.canceled || meeting.tier === "lo") && "opacity-60",
      )}
      onClick={props.onSelect}
    >
      <span className={cn("w-0.5 self-stretch rounded-full", TIER_RAIL[meeting.tier])} />
      <span className="w-24 shrink-0 text-muted-foreground text-xs tabular-nums">
        {meeting.allDay ? gt`All day` : `${clock(meeting.start)} – ${clock(meeting.end)}`}
      </span>
      <span className={cn("min-w-0 flex-1 truncate text-sm", meeting.canceled && "line-through")}>
        {meeting.title}
      </span>
      {status !== "" ? <span className="text-muted-foreground text-xs">{status}</span> : null}
      {meeting.joinUrl !== "" ? <VideoIcon className="size-3.5 text-muted-foreground" /> : null}
    </button>
  );
}

function WeekGrid(props: {
  readonly start: Date;
  readonly meetings: ReadonlyArray<VibeBossTodayMeeting>;
  readonly weekdays: ReadonlyArray<string>;
  readonly today: string;
  readonly selectedId: string | null;
  readonly onSelect: (id: string) => void;
  readonly onPickDay: (day: string) => void;
}) {
  const days = Array.from({ length: 7 }, (_, index) =>
    isoDate(new Date(props.start.getTime() + index * DAY)),
  );
  return (
    <div className="grid grid-cols-7 gap-1.5">
      {days.map((day, index) => {
        const items = props.meetings.filter((meeting) => localDay(meeting.start) === day);
        return (
          <div key={day} className="flex min-w-0 flex-col gap-1">
            <button
              type="button"
              className={cn(
                "rounded-md px-1.5 py-1 text-left text-xs hover:bg-accent",
                day === props.today ? "font-medium text-primary" : "text-muted-foreground",
              )}
              onClick={() => props.onPickDay(day)}
            >
              {props.weekdays[index]} {day.slice(5)}
            </button>
            {items.map((meeting) => (
              <button
                key={meeting.id}
                type="button"
                className={cn(
                  "flex min-w-0 flex-col rounded-md border-l-2 bg-accent/50 px-1.5 py-1 text-left text-xs hover:bg-accent",
                  meeting.tier === "hi"
                    ? "border-warning"
                    : meeting.tier === "mid"
                      ? "border-primary/50"
                      : "border-border opacity-60",
                  meeting.id === props.selectedId && "ring-1 ring-ring",
                )}
                onClick={() => props.onSelect(meeting.id)}
              >
                <span className="truncate font-medium">{meeting.title}</span>
                <span className="text-muted-foreground tabular-nums">{clock(meeting.start)}</span>
              </button>
            ))}
          </div>
        );
      })}
    </div>
  );
}

function MeetingDetail(props: {
  readonly meeting: VibeBossTodayMeeting;
  readonly weekdays: ReadonlyArray<string>;
  readonly onTier: (tier: VibeBossTodayTier) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { meeting } = props;
  const start = new Date(meeting.start);
  const tiers: ReadonlyArray<[VibeBossTodayTier, string, React.ReactNode]> = [
    ["hi", gt`Important`, <FlagIcon key="hi" />],
    ["mid", gt`Normal`, <BookmarkIcon key="mid" />],
    ["lo", gt`No need to go`, <MinusIcon key="lo" />],
  ];
  const status = {
    accepted: gt`Accepted`,
    tentative: gt`Maybe`,
    declined: gt`Declined`,
    pending: gt`Not answered`,
  } as const;
  return (
    <aside className="flex shrink-0 flex-col bg-background @max-xl/today:absolute @max-xl/today:inset-0 @max-xl/today:z-10 @xl/today:w-[380px] @xl/today:border-l">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b pr-2 pl-4">
        <h2 className="min-w-0 flex-1 truncate font-medium text-sm">{meeting.title}</h2>
        <Button size="icon-sm" variant="ghost" aria-label={gt`Close`} onClick={props.onClose}>
          <XIcon />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <dl className="grid grid-cols-[20px_1fr] items-center gap-x-2 gap-y-3 text-sm">
          <dt className="text-muted-foreground">
            <FlagIcon className="size-4" />
          </dt>
          <dd>
            <ToggleGroup
              aria-label={gt`Importance`}
              value={[meeting.tier]}
              onValueChange={(next) => {
                const tier = tiers.find(([key]) => key === next[0])?.[0];
                if (tier !== undefined) props.onTier(tier);
              }}
            >
              {tiers.map(([key, label, icon]) => (
                <Toggle key={key} value={key} className="whitespace-nowrap">
                  {icon}
                  {label}
                </Toggle>
              ))}
            </ToggleGroup>
          </dd>
          <dt className="text-muted-foreground">
            <ClockIcon className="size-4" />
          </dt>
          <dd className="tabular-nums">
            {props.weekdays[(start.getDay() + 6) % 7]} {start.getMonth() + 1}-{start.getDate()}{" "}
            {meeting.allDay ? gt`All day` : `${clock(meeting.start)} – ${clock(meeting.end)}`}
          </dd>
          {meeting.location !== "" ? (
            <>
              <dt className="text-muted-foreground">
                <MapPinIcon className="size-4" />
              </dt>
              <dd className="break-words">{meeting.location}</dd>
            </>
          ) : null}
          {meeting.organizer !== "" ? (
            <>
              <dt className="text-muted-foreground">
                <UserIcon className="size-4" />
              </dt>
              <dd>{gt`Organizer: ${{ name: meeting.organizer }}`}</dd>
            </>
          ) : null}
          <dt className="text-muted-foreground">
            <UsersIcon className="size-4" />
          </dt>
          <dd>
            {meeting.people.length > 0 ? (
              <span className="flex flex-wrap gap-1.5">
                {meeting.people.map((name) => (
                  <span key={name} className="rounded-md bg-accent px-2 py-0.5">
                    {name}
                  </span>
                ))}
              </span>
            ) : (
              gt`${{ count: meeting.attendees }} people`
            )}
            {meeting.myStatus !== null && meeting.myStatus !== "pending" ? (
              <span className="mt-1 block text-muted-foreground">{status[meeting.myStatus]}</span>
            ) : null}
          </dd>
        </dl>
        {meeting.joinUrl !== "" ? (
          <Button
            className="mt-4 w-full"
            render={<a href={meeting.joinUrl} target="_blank" rel="noreferrer" />}
          >
            <VideoIcon />
            <T>Join video meeting</T>
          </Button>
        ) : null}
        {meeting.notes !== "" ? (
          <p className="mt-5 whitespace-pre-wrap break-words text-muted-foreground text-sm">
            {meeting.notes}
          </p>
        ) : null}
      </div>
    </aside>
  );
}
