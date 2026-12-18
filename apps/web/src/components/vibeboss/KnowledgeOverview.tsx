import type { VibeBossKnowledgeDoc, VibeBossKnowledgeSummary } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { cn } from "../../lib/utils";

const WEEKS = 26;
const DAY_MS = 24 * 60 * 60 * 1000;
const LEVEL_CLASS = [
  "bg-accent",
  "bg-primary/30",
  "bg-primary/55",
  "bg-primary/80",
  "bg-primary",
] as const;

function dayKey(time: number): string {
  const date = new Date(time);
  return date.toISOString().slice(0, 10);
}

function level(count: number): number {
  return count === 0 ? 0 : count === 1 ? 1 : count === 2 ? 2 : count <= 4 ? 3 : 4;
}

function Stat(props: { readonly label: string; readonly value: number }) {
  return (
    <div className="flex flex-col gap-1">
      <dt className="text-muted-foreground text-sm">{props.label}</dt>
      <dd className="font-semibold text-3xl text-foreground tabular-nums">{props.value}</dd>
    </div>
  );
}

/** How much the folder holds and how often it changes, one square per day. */
export function KnowledgeOverview(props: {
  readonly docs: ReadonlyArray<VibeBossKnowledgeDoc>;
  readonly summary: VibeBossKnowledgeSummary | undefined;
  /** Generated topic documents, already counted in the files. */
  readonly topics?: number;
}) {
  const gt = useGT();
  // The grid ends on the day the page was opened; a page left open overnight keeps that day.
  const [now] = useState(() => Date.now());
  const counts = new Map(props.summary?.activity.map(({ name, count }) => [name, count]));
  let thisWeek = 0;
  for (const doc of props.summary ? [] : props.docs) {
    const time = Date.parse(doc.modifiedAt);
    if (Number.isNaN(time)) continue;
    counts.set(dayKey(time), (counts.get(dayKey(time)) ?? 0) + 1);
    if (now - time < 7 * DAY_MS) thisWeek++;
  }
  const days = Array.from({ length: WEEKS * 7 }, (_, index) =>
    dayKey(now - (WEEKS * 7 - 1 - index) * DAY_MS),
  );

  return (
    <section className="flex flex-wrap items-end justify-between gap-x-12 gap-y-6">
      <dl className="flex flex-wrap gap-x-12 gap-y-3">
        <Stat label={gt`Files`} value={props.summary?.total ?? props.docs.length} />
        {props.topics ? <Stat label={gt`Topic documents`} value={props.topics} /> : null}
        <Stat label={gt`Updated this week`} value={props.summary?.updatedThisWeek ?? thisWeek} />
        <Stat
          label={gt`Unorganized`}
          value={props.summary?.unorganized ?? props.docs.filter((doc) => !doc.organized).length}
        />
      </dl>
      <div className="flex w-full max-w-[22.5625rem] flex-col gap-1.5">
        <div
          role="img"
          aria-label={gt`Updates in the last 26 weeks`}
          className="grid grid-flow-col grid-cols-[repeat(26,minmax(0,1fr))] grid-rows-7 gap-0.75"
        >
          {days.map((key) => (
            <span
              key={key}
              className={cn(
                "aspect-square w-full rounded-xs",
                LEVEL_CLASS[level(counts.get(key) ?? 0)],
              )}
            />
          ))}
        </div>
        <div className="flex items-center gap-1 text-muted-foreground text-xs">
          <span className="flex-1">
            <T>Updates, last 26 weeks</T>
          </span>
          <T>Less</T>
          {LEVEL_CLASS.map((className) => (
            <span key={className} className={cn("size-2.75 rounded-xs", className)} />
          ))}
          <T>More</T>
        </div>
      </div>
    </section>
  );
}
