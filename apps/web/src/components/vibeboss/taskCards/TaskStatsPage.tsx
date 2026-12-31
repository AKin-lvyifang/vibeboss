import type { TaskCardKind } from "@t3tools/contracts/vibebossTaskCards";
import {
  type TaskCardShare,
  type TaskCardStatistics,
  taskCardTrailLevel,
} from "@t3tools/client-runtime/vibeboss-task-card-stats";
import {
  type TaskIdeaBoard,
  taskIdeaMentionedAt,
} from "@t3tools/client-runtime/vibeboss-task-cards";
import { taskCardKindLabel } from "@t3tools/client-runtime/vibeboss-task-card-text";
import type { QuotaReading, QuotaRing } from "@t3tools/client-runtime/vibeboss-quota-rings";
import { part, plural, T, useGT, useMessages } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";

import { Spinner } from "~/components/ui/spinner";
import { cn } from "~/lib/utils";

import { TaskChevron } from "./parts";
import css from "./taskStats.module.css";
import cards from "./taskCards.module.css";
import { localDay, useTaskDates } from "./taskDates";
import { TaskQuotaRing } from "./TaskQuotaRing";
import { TaskSegments } from "./TaskSegments";
import { TaskStatsTips, usePointedPart, useTaskStatsTip } from "./TaskStatsTip";

export interface TaskStatsView {
  readonly days: 7 | 30;
  readonly by: "roles" | "models";
  /** The whole list of who works, not only its first six. */
  readonly allShown: boolean;
}
export interface TaskStatsData {
  /** Null while no computer has reported any. */
  readonly stats: TaskCardStatistics | null;
  readonly status: "ready" | "loading" | "failed";
  readonly retry: () => void;
  /** Computers whose numbers are not in here, or not up to now. */
  readonly behind: ReadonlyArray<{
    readonly label: string;
    readonly online: boolean;
    /** The day its numbers go up to. Null when there are none. */
    readonly until: string | null;
  }>;
  readonly quotas: ReadonlyArray<QuotaRing>;
  readonly agentName: (driver: QuotaRing["driver"]) => string;
  readonly agentLogo: (driver: QuotaRing["driver"]) => ReactNode;
  readonly shareIcon: (share: TaskCardShare, by: TaskStatsView["by"]) => ReactNode;
  readonly modelName: (model: string) => string;
  readonly formatWhen: (iso: string) => string;
  readonly openUsage: () => void;
}
export interface TaskStatsPageProps {
  readonly data: TaskStatsData;
  readonly view: TaskStatsView;
  readonly onViewChange: (change: Partial<TaskStatsView>) => void;
  /** Tasks somebody works on or waits for the user with. */
  readonly openTasks: number;
  readonly ideas: TaskIdeaBoard;
  readonly onOpenIdeas: () => void;
}

/** From the bottom of a column to its top. */
const KINDS: ReadonlyArray<TaskCardKind> = ["bug", "improve", "feature", "doc", "research"];
const kindColor = (kind: TaskCardKind) =>
  ({ "--kind": `var(--task-kind-${kind})` }) as CSSProperties;
/** The day starts at six, so a night stays in one piece. */
const HOURS = Array.from({ length: 24 }, (_, index) => (index + 6) % 24);
const FIRST_SHOWN = 6;
/** An hour with a little work still shows. */
const SHORTEST_WORK = 4;
const TALLEST_HOUR = 46;
/** A year of weeks; more would not fit the widest panel. */
const WEEKS_KEPT = 53;

const round = (value: number) => (value >= 10 ? Math.round(value) : Math.round(value * 10) / 10);
const busiest = (hours: ReadonlyArray<number>) => hours.indexOf(Math.max(...hours));

function SectionHead(props: { readonly title: ReactNode; readonly children?: ReactNode }) {
  return (
    <div className={cards.sectionHead}>
      <h3>{props.title}</h3>
      <div className={cards.spring} />
      {props.children}
    </div>
  );
}

/** How much got done, day by day. Pointing at a day puts that day into the words above and below. */
function Finished(props: TaskStatsPageProps & { readonly stats: TaskCardStatistics }) {
  const { stats, view, openTasks } = props;
  const gt = useGT();
  const m = useMessages();
  const dates = useTaskDates();
  const tip = useTaskStatsTip();
  const { pointed, part: day, around } = usePointedPart<number>();
  const { finished } = stats;
  const last = finished.length - 1;
  const chosen = pointed === null ? undefined : finished[pointed];
  const counts = chosen?.counts ?? stats.finishedCounts;
  const total = chosen?.total ?? stats.finishedTotal;
  const most = Math.max(4, ...finished.map((one) => one.total));
  const perDay = Math.round(stats.finishedTotal / stats.days);
  const tasks = gt`${plural({ total }, { one: "1 task", other: part`${{ total }} tasks` })}`;
  const compared =
    stats.days === 7
      ? gt`${{ count: stats.finishedBefore }} in the 7 days before`
      : gt`${{ count: perDay }} a day on average`;
  const hours = (minutes: number) => {
    const value = round(minutes / 60);
    return gt`${plural({ value }, { one: "1 hour", other: part`${{ value }} hours` })}`;
  };
  const merged = stats.mergedPullRequests;
  const touches = stats.touchesPerTask === null ? null : round(stats.touchesPerTask);
  const cells = [
    {
      title: gt`Merged PRs`,
      value: gt({ context: "how many pull requests" })`${{ count: merged }}`,
      about: gt`Merged by your account, without those of others`,
    },
    {
      title: gt`Agents at work`,
      value: hours(stats.agentMinutes),
      about: gt`Leads and all members together, at most ${{ peak: stats.peak }} at the same time`,
    },
    {
      title: gt`While you were away`,
      value: hours(stats.minutesAlone),
      about: gt`Agents at work while you said nothing for half an hour before and after`,
    },
    {
      title: gt`Your part per task`,
      value:
        touches === null
          ? "–"
          : gt`${plural({ touches }, { one: "1 time", other: part`${{ touches }} times` })}`,
      about: gt`Buttons you pressed and sentences you added from sending it out to done`,
    },
  ];
  return (
    <div className={css.box}>
      <div className={css.top}>
        <div>
          <b>
            {chosen === undefined
              ? gt`${{ tasks }} done`
              : gt`${{ tasks }} done on ${{ day: dates.dayAndWeekday(chosen.date) }}`}
          </b>
          <p>
            {openTasks > 0 ? gt`${{ compared }}, ${{ count: openTasks }} still going on` : compared}
          </p>
        </div>
        <TaskSegments
          name="days"
          label={gt`How far back`}
          value={view.days}
          options={([7, 30] as const).map((value) => ({
            value,
            label: gt`${{ days: value }} days`,
          }))}
          onChange={(days) => props.onViewChange({ days })}
        />
      </div>
      <div
        key={stats.days}
        className={css.days}
        data-pointed={pointed !== null || undefined}
        data-many={stats.days === 30 || undefined}
        {...around}
      >
        {finished.map((one, index) => (
          <div
            key={one.date}
            role="img"
            aria-label={`${dates.dayAndWeekday(one.date)}: ${one.total}`}
            data-chosen={index === pointed || undefined}
            data-today={index === last || undefined}
            {...day(index)}
          >
            <span style={{ height: `${(one.total / most) * 92}%` }}>
              {[...KINDS]
                .reverse()
                .map(
                  (kind) =>
                    one.counts[kind] > 0 && (
                      <i key={kind} style={{ ...kindColor(kind), flexGrow: one.counts[kind] }} />
                    ),
                )}
            </span>
            <small>
              {index === last ? (
                <T>Today</T>
              ) : stats.days === 7 ? (
                dates.weekday(one.date)
              ) : (
                (last - index) % 7 === 0 && dates.day(one.date)
              )}
            </small>
          </div>
        ))}
      </div>
      <div className={css.legend}>
        {KINDS.map((kind) => (
          <span key={kind} data-none={counts[kind] === 0 || undefined}>
            <i style={kindColor(kind)} />
            {taskCardKindLabel(kind, m)}
            <b>{counts[kind]}</b>
          </span>
        ))}
      </div>
      <div className={css.cells}>
        {cells.map(({ title, value, about }) => (
          <div key={title} {...tip({ title, lines: [about] })}>
            <span>{title}</span>
            <b>{value}</b>
            <span className="sr-only">{about}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** When the user talks and when the agents work, then every day since the first one. */
function BusyHours({ stats }: { readonly stats: TaskCardStatistics }) {
  const gt = useGT();
  const dates = useTaskDates();
  const { pointed, part: hourPart, around } = usePointedPart<number>();
  const { messagesPerHour, agentMinutesPerHour } = stats;
  const mostSaid = Math.max(...messagesPerHour);
  const mostWork = Math.max(...agentMinutesPerHour);
  const said = pointed === null ? 0 : messagesPerHour[pointed]!;
  const worked = pointed === null ? 0 : round(agentMinutesPerHour[pointed]! / 60);
  const mostAt = (hours: ReadonlyArray<number>) =>
    gt`most at ${{ hour: dates.hour(busiest(hours)) }}`;
  const none = gt({ context: "nothing in these days" })`none`;
  return (
    <div className={css.box}>
      <div className={css.now} data-pointed={pointed !== null || undefined}>
        <span>
          <i data-who="user" />
          {pointed === null ? (
            <>
              <T>You talking</T>
              <b>{mostSaid === 0 ? none : mostAt(messagesPerHour)}</b>
            </>
          ) : (
            <>
              {gt`At ${{ hour: dates.hour(pointed) }} you said`}
              <b>
                {gt`${plural({ said }, { one: "1 sentence", other: part`${{ said }} sentences` })}`}
              </b>
            </>
          )}
        </span>
        <span>
          <i data-who="agents" />
          {pointed === null ? (
            <>
              <T>Agents working</T>
              <b>{mostWork === 0 ? none : mostAt(agentMinutesPerHour)}</b>
            </>
          ) : (
            <>
              <T>Agents worked</T>
              <b>
                {gt`${plural({ value: worked }, { one: "1 hour", other: part`${{ value: worked }} hours` })}`}
              </b>
            </>
          )}
        </span>
      </div>
      <div className={css.hours} data-pointed={pointed !== null || undefined} {...around}>
        {HOURS.map((hour) => (
          <div key={hour} data-chosen={hour === pointed || undefined} {...hourPart(hour)}>
            <i
              data-who="user"
              style={{
                height: mostSaid && (messagesPerHour[hour]! / mostSaid) * TALLEST_HOUR,
              }}
            />
            <i
              data-who="agents"
              style={{
                height: mostWork && (agentMinutesPerHour[hour]! / mostWork) * TALLEST_HOUR,
                minHeight: agentMinutesPerHour[hour]! > 0 ? SHORTEST_WORK : 0,
              }}
            />
            {hour % 6 === 0 && <small>{dates.hour(hour)}</small>}
          </div>
        ))}
      </div>
      {stats.trail.length > 0 && <Trail stats={stats} />}
    </div>
  );
}

function Trail({ stats }: { readonly stats: TaskCardStatistics }) {
  const gt = useGT();
  const dates = useTaskDates();
  const tip = useTaskStatsTip();
  const { trail, daysUsed, streak } = stats;
  const first = trail[0]!.date;
  // Weeks run from Monday to Sunday.
  const lead = (new Date(`${first}T00:00:00Z`).getUTCDay() + 6) % 7;
  const weeks = Array.from({ length: Math.ceil((lead + trail.length) / 7) }, (_, week) =>
    Array.from({ length: 7 }, (_unused, day) => trail[week * 7 + day - lead]),
  ).slice(-WEEKS_KEPT);
  const days = (count: number) =>
    gt`${plural({ count }, { one: "1 day", other: part`${{ count }} days` })}`;
  const about = (day: (typeof trail)[number]) => {
    const { messages, assigned } = day;
    if (messages === 0) return gt`Not used`;
    const said = gt`${plural({ messages }, { one: "Said 1 sentence", other: part`Said ${{ messages }} sentences` })}`;
    if (assigned === 0) return said;
    const hours = round(day.agentMinutes / 60);
    return gt`${{ said }}, gave out work ${plural({ assigned }, { one: "once", other: part`${{ assigned }} times` })}, agents worked ${plural({ hours }, { one: "1 hour", other: part`${{ hours }} hours` })}`;
  };
  return (
    <div className={css.trail}>
      <div
        role="img"
        aria-label={gt`${{ first: dates.day(first) }} until today: used on ${{ used: days(daysUsed) }}, ${{ streak: days(streak) }} in a row`}
        className={css.weeks}
      >
        {weeks.toReversed().map((week) => (
          <div key={week.find((day) => day !== undefined)!.date}>
            {week.map((day, index) =>
              day === undefined ? (
                // Places before the first day and after today; they never change places.
                // oxlint-disable-next-line react/no-array-index-key
                <i key={index} data-level="none" />
              ) : (
                <i
                  key={day.date}
                  data-level={taskCardTrailLevel(day.messages)}
                  {...tip({ title: dates.dayAndWeekday(day.date), lines: [about(day)] })}
                />
              ),
            )}
          </div>
        ))}
      </div>
      <dl>
        <dt>
          <T>Days in a row</T>
        </dt>
        <dd>{days(streak)}</dd>
        <dt>
          <T>Days used</T>
        </dt>
        <dd>{days(daysUsed)}</dd>
        <dt>
          <T>First day</T>
        </dt>
        <dd>{dates.day(first)}</dd>
      </dl>
    </div>
  );
}

function Quotas({ data }: { readonly data: TaskStatsData }) {
  const gt = useGT();
  const dates = useTaskDates();
  const tip = useTaskStatsTip();
  if (data.quotas.length === 0) {
    return (
      <p className={cn(css.box, css.none)}>
        <T>No agent whose limits can be read</T>
      </p>
    );
  }
  const sessionLine = ({ percent, minutes, resetsAt }: QuotaReading) => {
    const hours = Math.round((minutes ?? 300) / 60);
    const left = gt`${{ percent }}% of ${{ hours }} hours left`;
    if (resetsAt === null) return left;
    return gt`${{ left }}, resets at ${{ time: data.formatWhen(new Date(resetsAt).toISOString()) }}`;
  };
  const longLine = ({ percent, kind, resetsAt }: NonNullable<QuotaRing["long"]>) => {
    const left =
      kind === "weekly"
        ? gt`${{ percent }}% of the week left`
        : gt`${{ percent }}% of the month left`;
    if (resetsAt === null) return left;
    const date = localDay(new Date(resetsAt).toISOString());
    return gt`${{ left }}, resets ${{ day: kind === "weekly" ? dates.longWeekday(date) : dates.day(date) }}`;
  };
  return (
    <div className={cn(css.box, css.quotas)}>
      {data.quotas.map((ring) => {
        const title = data.agentName(ring.driver);
        const lines = [
          ...(ring.session === null ? [] : [sessionLine(ring.session)]),
          ...(ring.long === null ? [] : [longLine(ring.long)]),
        ];
        const known = lines.length > 0 ? lines : [gt`Could not be read`];
        return (
          <button
            key={ring.driver}
            type="button"
            aria-label={`${title}: ${known.join("; ")}`}
            onClick={data.openUsage}
            {...tip({ title, lines: known })}
          >
            <TaskQuotaRing ring={ring} logo={data.agentLogo(ring.driver)} />
            <b>{title}</b>
          </button>
        );
      })}
    </div>
  );
}

/** How much work each member or model was given, and how much of it came back. */
function Shares(props: TaskStatsPageProps & { readonly stats: TaskCardStatistics }) {
  const { data, view } = props;
  const gt = useGT();
  const { named, other } = props.stats[view.by];
  const split = named.length > FIRST_SHOWN;
  const all = [...named, ...(other === null ? [] : [other])];
  const shown = split && !view.allShown ? named.slice(0, FIRST_SHOWN) : all;
  const rest = all.slice(FIRST_SHOWN);
  const most = Math.max(1, ...all.map(({ assigned }) => assigned));
  if (all.length === 0) {
    return (
      <p className={cn(css.box, css.none)}>
        <T>No work was given out in these days</T>
      </p>
    );
  }
  return (
    <div className={css.box}>
      <div className={cn(css.share, css.shareHead)}>
        <span />
        <span>
          <i />
          <T>Done at once</T>
          <i data-again />
          <T context="work that was sent back">Redone</T>
        </span>
        <span>
          <T context="how often work was given to someone">Given</T>
        </span>
        <span>
          <T context="work that was sent back">Redone</T>
        </span>
      </div>
      {shown.map((share) => {
        const { assigned, reworked } = share;
        const name =
          share === other
            ? gt({ context: "everyone else in a list" })`Others`
            : view.by === "models"
              ? data.modelName(share.name)
              : share.name;
        const given = gt`${{ name }}: given work ${plural({ assigned }, { one: "once", other: part`${{ assigned }} times` })}`;
        return (
          <div key={share.name} className={css.share}>
            <span>
              {data.shareIcon(share, view.by)}
              <span dir="auto">{name}</span>
            </span>
            <span
              role="img"
              aria-label={
                reworked === null ? given : gt`${{ given }}, ${{ percent: reworked }}% redone`
              }
            >
              <i style={{ width: `${Math.max((assigned / most) * 100, 1.5)}%` }}>
                {reworked !== null && reworked > 0 && <i style={{ width: `${reworked}%` }} />}
              </i>
            </span>
            <b>{assigned}</b>
            <span data-high={(reworked !== null && reworked >= 40) || undefined}>
              {reworked !== null && `${reworked}%`}
            </span>
          </div>
        );
      })}
      {split && (
        <button
          type="button"
          className={css.more}
          aria-expanded={view.allShown}
          onClick={() => props.onViewChange({ allShown: !view.allShown })}
        >
          {view.allShown ? (
            <T context="show a shorter list">Show less</T>
          ) : (
            gt`${{ count: rest.length }} more, ${{ times: rest.reduce((sum, { assigned }) => sum + assigned, 0) }} times in all`
          )}
          <TaskChevron open={view.allShown} />
        </button>
      )}
    </div>
  );
}

function IdeasLine({ ideas, onOpenIdeas }: TaskStatsPageProps) {
  const gt = useGT();
  const dates = useTaskDates();
  const { total: count, oldest } = ideas;
  return (
    <button type="button" className={cn(css.box, css.ideas)} onClick={onOpenIdeas}>
      <b>{gt`${{ count }} not started`}</b>
      <span dir="auto">
        {oldest === null
          ? gt`All of them are under way`
          : gt`The oldest is “${{ title: oldest.card.title }}”, mentioned ${{ day: dates.day(localDay(taskIdeaMentionedAt(oldest.card))) }}`}
      </span>
      <ChevronRightIcon aria-hidden />
    </button>
  );
}

/** Said when a computer is missing from the numbers or stopped adding to them. */
function Behind({ data }: { readonly data: TaskStatsData }) {
  const gt = useGT();
  const dates = useTaskDates();
  if (data.stats === null || data.behind.length === 0) return null;
  return (
    <div className={css.behind}>
      {data.behind.map(({ label: computer, online, until }) => (
        <p key={computer}>
          {until !== null
            ? gt`${{ computer }} is offline. Its numbers go up to ${{ day: dates.day(until) }}`
            : online
              ? gt`The numbers of ${{ computer }} could not be read`
              : gt`${{ computer }} is offline. Its numbers are missing here`}
        </p>
      ))}
    </div>
  );
}

function StatsNotice({ data }: { readonly data: TaskStatsData }) {
  return (
    <div className={cards.notice}>
      {data.status === "loading" ? (
        <>
          <Spinner size="sm" tone="muted" />
          <span>
            <T>Loading statistics</T>
          </span>
        </>
      ) : (
        <>
          <span>
            <T>Statistics could not be loaded</T>
          </span>
          <button type="button" className={cards.textAction} data-tone="info" onClick={data.retry}>
            <T>Try again</T>
          </button>
        </>
      )}
    </div>
  );
}

/** What got done, what is left to spend, who works and when. Two columns once the panel is wide. */
export function TaskStatsPage(props: TaskStatsPageProps) {
  const { data, view } = props;
  const { stats } = data;
  const gt = useGT();
  return (
    <TaskStatsTips>
      <div className={cn(cards.page, css.page)} data-motion-box data-touch-controls>
        <Behind data={data} />
        {stats === null && <StatsNotice data={data} />}
        <div className={css.columns}>
          <div>
            {stats !== null && (
              <>
                <section data-place="finished">
                  <Finished {...props} stats={stats} />
                </section>
                <section data-place="hours">
                  <SectionHead title={<T>Busy hours</T>} />
                  <BusyHours stats={stats} />
                </section>
              </>
            )}
          </div>
          <div>
            <section data-place="quotas">
              <SectionHead title={<T>Limits left</T>} />
              <Quotas data={data} />
            </section>
            {stats !== null && (
              <section data-place="shares">
                <SectionHead title={<T>Who does the work</T>}>
                  <TaskSegments
                    name="by"
                    label={gt`Who does the work`}
                    value={view.by}
                    options={[
                      { value: "roles", label: gt({ context: "members of a team" })`Roles` },
                      { value: "models", label: gt({ context: "language models" })`Models` },
                    ]}
                    onChange={(by) => props.onViewChange({ by, allShown: false })}
                  />
                </SectionHead>
                <Shares {...props} stats={stats} />
              </section>
            )}
            <section data-place="ideas">
              <SectionHead title={<T>Ideas</T>} />
              <IdeasLine {...props} />
            </section>
          </div>
        </div>
      </div>
    </TaskStatsTips>
  );
}
