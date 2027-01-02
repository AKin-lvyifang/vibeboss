import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SuperAgentEarlierThreads } from "@t3tools/contracts/vibebossSuperAgent";
import type { TaskCardFinished } from "@t3tools/contracts/vibebossTaskCards";
import * as DateTime from "effect/DateTime";

import { type TaskCardEntry, type TaskCardFeed, taskCardKey } from "./vibebossTaskCards.ts";

/**
 * Changes whenever a card is finished, goes back to work, or is written on after it was done.
 * Cards at work count too: one that was put away first shows up in the feed when it goes back.
 */
export const finishedCardsSignature = (feed: TaskCardFeed | null): string =>
  [...(feed?.cards.values() ?? [])]
    .map(({ id, revision, status }) => (status === "done" ? `${id}:${revision}` : id))
    .sort()
    .join("\n");

/** How many cards every computer finished per month, the latest month first. */
export function mergeFinishedMonths(
  answers: ReadonlyArray<Pick<TaskCardFinished, "months"> | null>,
): TaskCardFinished["months"] {
  const counts = new Map<string, number>();
  for (const { month, count } of answers.flatMap((answer) => answer?.months ?? [])) {
    counts.set(month, (counts.get(month) ?? 0) + count);
  }
  return [...counts]
    .map(([month, count]) => ({ month, count }))
    .sort((a, b) => b.month.localeCompare(a.month));
}

/** One month of every computer, the latest first. */
export function mergeFinishedCards(
  machines: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly online: boolean;
    readonly cards: TaskCardFinished["cards"];
  }>,
): TaskCardEntry[] {
  return machines
    .flatMap(({ environmentId, online, cards }) =>
      cards.map((card) => ({
        key: taskCardKey(environmentId, card.id),
        environmentId,
        online,
        card,
      })),
    )
    .sort((a, b) => Date.parse(b.card.finishedAt ?? "") - Date.parse(a.card.finishedAt ?? ""));
}

/** Runs of cards finished on the same day, by the offset the months were counted with. */
export function finishedCardDays(entries: ReadonlyArray<TaskCardEntry>, utcOffsetMinutes: number) {
  const days: { day: string; entries: TaskCardEntry[] }[] = [];
  for (const entry of entries) {
    const at = Date.parse(entry.card.finishedAt ?? "") + utcOffsetMinutes * 60_000;
    const day = DateTime.formatIsoDateUtc(DateTime.makeUnsafe(at));
    const last = days.at(-1);
    if (last?.day === day) last.entries.push(entry);
    else days.push({ day, entries: [entry] });
  }
  return days;
}

export interface EarlierProject {
  readonly key: string;
  readonly title: string;
  readonly count: number;
  /** The same project on each computer that has earlier threads of it. */
  readonly members: ReadonlyArray<
    Pick<SuperAgentEarlierThreads["projects"][number], "projectId"> & {
      readonly environmentId: EnvironmentId;
    }
  >;
}

/** Puts copies of a project together as `groupOf` says. A shared title alone does not. */
export function mergeEarlierProjects(
  machines: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly projects: SuperAgentEarlierThreads["projects"];
  }>,
  groupOf: (
    member: EarlierProject["members"][number],
  ) => { readonly key: string; readonly title: string } | undefined,
): EarlierProject[] {
  const merged = new Map<string, EarlierProject>();
  for (const { environmentId, projects } of machines) {
    for (const { projectId, title, count } of projects) {
      const member = { environmentId, projectId };
      const group = groupOf(member) ?? { key: `${environmentId}:${projectId}`, title };
      const before = merged.get(group.key);
      merged.set(group.key, {
        ...group,
        count: (before?.count ?? 0) + count,
        members: [...(before?.members ?? []), member],
      });
    }
  }
  return [...merged.values()].sort((a, b) => b.count - a.count || a.title.localeCompare(b.title));
}
