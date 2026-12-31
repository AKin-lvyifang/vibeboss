import type { TaskCardKind, TaskCardStats } from "@t3tools/contracts/vibebossTaskCards";
import * as DateTime from "effect/DateTime";

const DAY = 1440;
/** A guess from the plan: how long after the user's last word, and before the next, they are there. */
const PRESENT_MINUTES = 30;
/** Fewer threads than this say nothing about how often work comes back. */
const MIN_THREADS_FOR_REWORK = 5;

type Span = readonly [number, number];
type Counts = Readonly<Record<TaskCardKind, number>>;
const NOTHING: Counts = { bug: 0, improve: 0, feature: 0, doc: 0, research: 0 };
const addCounts = (a: Counts, b: Counts): Counts => ({
  bug: a.bug + b.bug,
  improve: a.improve + b.improve,
  feature: a.feature + b.feature,
  doc: a.doc + b.doc,
  research: a.research + b.research,
});
const totalOf = (counts: Counts) => Object.values(counts).reduce((sum, count) => sum + count, 0);
const sum = (values: ReadonlyArray<number>) => values.reduce((total, value) => total + value, 0);

/** Days since 1970, so dates can be counted without a time zone. */
const dayNumber = (date: string) => Math.round(Date.parse(`${date}T00:00:00.000Z`) / 86_400_000);
const dateOf = (day: number) =>
  DateTime.formatIso(DateTime.makeUnsafe(day * 86_400_000)).slice(0, 10);
const range = (from: number, to: number) =>
  Array.from({ length: Math.max(0, to - from + 1) }, (_, index) => from + index);

/** Overlapping stretches joined into one, in order. */
function joined(spans: ReadonlyArray<Span>): Array<Span> {
  const result: Array<Span> = [];
  for (const [start, end] of [...spans].sort((a, b) => a[0] - b[0])) {
    const last = result.at(-1);
    if (last !== undefined && start <= last[1])
      result[result.length - 1] = [last[0], Math.max(last[1], end)];
    else result.push([start, end]);
  }
  return result;
}

function peakOf(spans: ReadonlyArray<Span>): number {
  const changes = spans
    .flatMap(([start, end]) => [[start, 1] as const, [end, -1] as const])
    // Work that ends as other work starts is not at the same time.
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let running = 0;
  let peak = 0;
  for (const [, change] of changes) {
    running += change;
    peak = Math.max(peak, running);
  }
  return peak;
}

/** Minutes of agent work the user was not there for. Two agents at once count twice. */
function minutesAlone(spans: ReadonlyArray<Span>, messages: ReadonlyArray<number>): number {
  const present = joined(
    messages.map((at) => [at - PRESENT_MINUTES, at + PRESENT_MINUTES] as const),
  );
  let from = 0;
  let alone = 0;
  for (const [start, end] of [...spans].sort((a, b) => a[0] - b[0])) {
    while (from < present.length && present[from]![1] <= start) from += 1;
    alone += end - start;
    for (let index = from; index < present.length && present[index]![0] < end; index += 1) {
      alone -= Math.min(end, present[index]![1]) - Math.max(start, present[index]![0]);
    }
  }
  return alone;
}

function minutesPerHour(spans: ReadonlyArray<Span>, offset: number): Array<number> {
  const hours = Array.from({ length: 24 }, () => 0);
  for (const [start, end] of spans) {
    for (let at = start; at < end;) {
      const hour = Math.floor((at + offset) / 60);
      const next = Math.min(end, (hour + 1) * 60 - offset);
      hours[hour % 24]! += next - at;
      at = next;
    }
  }
  return hours;
}

export interface TaskCardShare {
  readonly name: string;
  readonly driver?: string;
  readonly assigned: number;
  /** Percent of the threads that were sent back. Null when there are too few to tell. */
  readonly reworked: number | null;
}
export interface TaskCardShares {
  /** Most work first. */
  readonly named: ReadonlyArray<TaskCardShare>;
  /** Work nobody can be named for. */
  readonly other: TaskCardShare | null;
}

function shares(rows: TaskCardStats["roles"]): TaskCardShares {
  const byName = new Map<string, TaskCardStats["roles"][number] & { readonly most: number }>();
  for (const row of rows) {
    const old = byName.get(row.name);
    const lead = old === undefined || row.assigned > old.most ? row : old;
    byName.set(row.name, {
      name: row.name,
      ...(lead.driver !== undefined && { driver: lead.driver }),
      assigned: (old?.assigned ?? 0) + row.assigned,
      threads: (old?.threads ?? 0) + row.threads,
      reworked: (old?.reworked ?? 0) + row.reworked,
      most: Math.max(old?.most ?? 0, row.assigned),
    });
  }
  const all = [...byName.values()]
    .sort((a, b) => b.assigned - a.assigned || a.name.localeCompare(b.name))
    .map(({ name, driver, assigned, threads, reworked }): TaskCardShare => ({
      name,
      ...(driver !== undefined && { driver }),
      assigned,
      reworked: threads < MIN_THREADS_FOR_REWORK ? null : Math.round((reworked / threads) * 100),
    }));
  return {
    named: all.filter(({ name }) => name !== "other"),
    other: all.find(({ name }) => name === "other") ?? null,
  };
}

/**
 * The statistics of every computer as one. Peaks, hours and time alone come from everybody's
 * stretches together: they cannot be added up. Null when no computer reported any.
 */
export function mergeTaskCardStats(
  parts: ReadonlyArray<TaskCardStats>,
  /** Minutes east of UTC, the ones the computers were asked with. */
  utcOffsetMinutes: number,
) {
  const [first] = parts;
  if (first === undefined) return null;
  const { days } = first;
  const today = Math.max(
    ...parts.map(({ computedAt }) =>
      Math.floor((Date.parse(computedAt) / 60_000 + utcOffsetMinutes) / DAY),
    ),
  );
  const spans = parts.flatMap(({ agentSpans }) => agentSpans);
  const messages = parts.flatMap((part) => part.messages);

  const countsByDay = new Map<number, Counts>();
  const trailByDay = new Map<number, Omit<TaskCardStats["trail"][number], "date">>();
  for (const part of parts) {
    for (const { date, counts } of part.finished) {
      const day = dayNumber(date);
      countsByDay.set(day, addCounts(countsByDay.get(day) ?? NOTHING, counts));
    }
    for (const { date, ...row } of part.trail) {
      const day = dayNumber(date);
      const old = trailByDay.get(day);
      trailByDay.set(day, {
        messages: (old?.messages ?? 0) + row.messages,
        assigned: (old?.assigned ?? 0) + row.assigned,
        agentMinutes: (old?.agentMinutes ?? 0) + row.agentMinutes,
      });
    }
  }
  const finished = range(today - days + 1, today).map((day) => {
    const counts = countsByDay.get(day) ?? NOTHING;
    return { date: dateOf(day), counts, total: totalOf(counts) };
  });
  const finishedCounts = finished.reduce((all, { counts }) => addCounts(all, counts), NOTHING);
  const finishedTotal = totalOf(finishedCounts);

  const firstDay = Math.min(today, ...trailByDay.keys());
  const trail =
    trailByDay.size === 0
      ? []
      : range(firstDay, today).map((day) => ({
          date: dateOf(day),
          ...(trailByDay.get(day) ?? { messages: 0, assigned: 0, agentMinutes: 0 }),
        }));
  const used = trail.map((day) => day.messages > 0);
  // The day is not over: a silent morning does not end a streak.
  const latest = used.at(-1) === true ? used.length : used.length - 1;
  const lastGap = used.slice(0, Math.max(0, latest)).lastIndexOf(false);

  const messagesPerHour = Array.from({ length: 24 }, () => 0);
  for (const at of messages) messagesPerHour[Math.floor((at + utcOffsetMinutes) / 60) % 24]! += 1;

  return {
    days,
    finished,
    finishedCounts,
    finishedTotal,
    finishedBefore: sum(parts.map((part) => part.finishedBefore)),
    /** Clicks and sentences per finished task. Null while nothing is finished. */
    touchesPerTask:
      finishedTotal === 0 ? null : sum(parts.map(({ touches }) => touches)) / finishedTotal,
    mergedPullRequests: new Set(parts.flatMap((part) => part.mergedPullRequests)).size,
    agentMinutes: sum(spans.map(([start, end]) => end - start)),
    minutesAlone: minutesAlone(spans, messages),
    peak: peakOf(spans),
    messagesPerHour,
    agentMinutesPerHour: minutesPerHour(spans, utcOffsetMinutes),
    roles: shares(parts.flatMap((part) => part.roles)),
    models: shares(parts.flatMap((part) => part.models)),
    trail,
    daysUsed: used.filter(Boolean).length,
    streak: Math.max(0, latest - lastGap - 1),
  };
}
export type TaskCardStatistics = NonNullable<ReturnType<typeof mergeTaskCardStats>>;

/** How dark a day is in the calendar, by how much the user said. */
export const taskCardTrailLevel = (messages: number): 0 | 1 | 2 | 3 | 4 =>
  messages === 0 ? 0 : messages < 30 ? 1 : messages < 70 ? 2 : messages < 110 ? 3 : 4;
