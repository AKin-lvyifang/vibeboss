import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  mergeEarlierProjects,
  mergeFinishedCards,
  mergeFinishedMonths,
} from "@t3tools/client-runtime/vibeboss-task-archive";
import {
  isTaskCardUnderWay,
  type TaskCardEntry,
  taskCardKey,
} from "@t3tools/client-runtime/vibeboss-task-cards";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { TaskCardRef } from "@t3tools/contracts/vibebossTaskCards";
import { useNavigate } from "@tanstack/react-router";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { FolderIcon } from "lucide-react";
import { useState } from "react";

import { ProjectFavicon } from "~/components/ProjectFavicon";
import { useSettingsProjectGroups } from "~/components/settings/useSettingsProjectGroups";
import { useTaskCardStore } from "~/components/vibeboss/taskCards/taskCardStore";
import { useTaskCardDetails } from "~/components/vibeboss/taskCards/useLiveTaskCards";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useEnvironments } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { vibeBossEnvironment } from "~/state/vibeboss";
import { buildThreadRouteParams } from "~/threadRoutes";
import { EARLIER, EARLIER_PAGE, type EarlierThreadsData, type TaskArchive } from "./StoryChapter";

const { finished, detail } = vibeBossEnvironment.taskCards;
const { earlierThreads } = vibeBossEnvironment.superAgent;

const answerOf = <A,>(result: AsyncResult.AsyncResult<A, unknown>) => ({
  value: Option.getOrNull(AsyncResult.value(result)),
  failed: AsyncResult.isFailure(result),
});

const readClock = () => {
  const utcOffsetMinutes = -new Date().getTimezoneOffset();
  const local = new Date(Date.now() + utcOffsetMinutes * 60_000).toISOString();
  return { utcOffsetMinutes, thisMonth: local.slice(0, 7) };
};

const finishedOf = (environmentId: EnvironmentId, utcOffsetMinutes: number, month?: string) =>
  finished({
    environmentId,
    input: { utcOffsetMinutes, ...(month === undefined ? {} : { month }) },
  });

type ArchiveKey = readonly [
  ids: ReadonlyArray<EnvironmentId>,
  month: string | null,
  utcOffsetMinutes: number,
];

/**
 * A month of every computer. Each first names its own latest month, and the latest of those is the
 * one shown unless the user picked another. Only computers with cards in that month are asked again.
 */
const archiveAtom = Atom.family((key: string) =>
  Atom.make((get) => {
    const [ids, picked, utcOffsetMinutes] = JSON.parse(key) as ArchiveKey;
    const latest = ids.map((id) => answerOf(get(finishedOf(id, utcOffsetMinutes))));
    const months = mergeFinishedMonths(latest.map(({ value }) => value));
    const month = picked ?? months[0]?.month ?? null;
    const computers = ids.map((id, index) => {
      const { value, failed } = latest[index]!;
      if (value === null) return { cards: null, failed };
      if (value.month === month) return { cards: value.cards, failed };
      if (month === null || !value.months.some((one) => one.month === month)) {
        return { cards: [], failed };
      }
      const answer = answerOf(get(finishedOf(id, utcOffsetMinutes, month)));
      return { cards: answer.value?.cards ?? null, failed: answer.failed };
    });
    return { months, month, computers };
  }).pipe(Atom.withLabel("web-task-archive")),
);

const earlierCountsAtom = Atom.family((key: string) =>
  Atom.make((get) => {
    const [ids, before] = JSON.parse(key) as [ReadonlyArray<EnvironmentId>, string | null];
    return ids.map((environmentId) =>
      before === null
        ? { value: null, failed: false }
        : answerOf(get(earlierThreads({ environmentId, input: { before } }))),
    );
  }).pipe(Atom.withLabel("web-earlier-thread-counts")),
);

type EarlierKey = readonly [
  before: string,
  members: ReadonlyArray<readonly [EnvironmentId, ProjectId]>,
  pages: number,
];

/** As many pages from each copy of the project as are shown, so what is shown is in order. */
const earlierThreadsAtom = Atom.family((key: string) =>
  Atom.make((get) => {
    const [before, members, pages] = JSON.parse(key) as EarlierKey;
    const unread: ReturnType<typeof earlierThreads>[] = [];
    let failed = false;
    const threads = members.flatMap(([environmentId, projectId]) => {
      const found: EarlierThreadsData["threads"][number][] = [];
      let cursor: string | null | undefined;
      for (let page = 0; page < pages && cursor !== null; page += 1) {
        const query = earlierThreads({
          environmentId,
          input: { before, projectId, ...(cursor === undefined ? {} : { cursor }) },
        });
        const answer = answerOf(get(query));
        if (answer.value === null) {
          unread.push(query);
          failed ||= answer.failed;
          break;
        }
        found.push(...answer.value.threads.map((thread) => ({ environmentId, ...thread })));
        cursor = answer.value.nextCursor;
      }
      return found;
    });
    return {
      threads: threads
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
        .slice(0, pages * EARLIER_PAGE),
      status: failed
        ? ("failed" as const)
        : unread.length > 0
          ? ("loading" as const)
          : ("ready" as const),
      unread,
    };
  }).pipe(Atom.withLabel("web-earlier-threads")),
);

const LiveEarlierThreads: NonNullable<TaskArchive["earlier"]>["Threads"] = (props) => {
  const { before, project, pages } = props;
  const { unread, ...data } = useAtomValue(
    earlierThreadsAtom(
      JSON.stringify([
        before,
        project.members.map(({ environmentId, projectId }) => [environmentId, projectId] as const),
        pages,
      ] satisfies EarlierKey),
    ),
  );
  return props.children({
    ...data,
    retry: () => {
      for (const query of unread) appAtomRegistry.refresh(query);
    },
  });
};

/**
 * What was finished on every connected computer, by month. `before` is when the Super Agent was
 * first opened. `asked` is a card something else on the page points at, which may be in no list.
 */
export function useTaskArchive(
  before: string | null,
  asked: TaskCardRef | null,
  listed: ReadonlyArray<TaskCardEntry>,
): TaskArchive & { readonly entries: ReadonlyArray<TaskCardEntry> } {
  const navigate = useNavigate();
  const { environments, isReady } = useEnvironments();
  const groups = useSettingsProjectGroups();
  const [picked, setPicked] = useState<string | null>(null);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const openKey = useTaskCardStore((state) => state.details?.key);
  const known = environments.filter(({ entry }) => entry.enabled);
  const ids = known.map(({ environmentId }) => environmentId);
  const [{ utcOffsetMinutes, thisMonth }] = useState(readClock);
  const working = listed.filter(({ card }) => isTaskCardUnderWay(card));
  // What is being done is on this month's page, which may have nothing finished yet.
  const month = picked === EARLIER ? null : (picked ?? (working.length > 0 ? thisMonth : null));
  const read = useAtomValue(
    archiveAtom(JSON.stringify([ids, month, utcOffsetMinutes] satisfies ArchiveKey)),
  );
  const counts = useAtomValue(earlierCountsAtom(JSON.stringify([ids, before])));

  const reachable = (index: number) => {
    const { phase } = known[index]!.connection;
    return phase === "connected" || phase === "connecting";
  };
  const isOnline = (environmentId: EnvironmentId) =>
    known.some(
      (one) => one.environmentId === environmentId && one.connection.phase === "connected",
    );
  const loading =
    !isReady ||
    read.computers.some(
      ({ cards, failed }, index) => cards === null && !failed && reachable(index),
    );
  // Another month replaces the one on the page once every computer answered for it.
  const [settled, setSettled] = useState<{ ids: string; read: typeof read } | null>(null);
  const idsKey = ids.join("\n");
  if (!loading && settled?.read !== read) setSettled({ ids: idsKey, read });
  const shown = loading && settled?.ids === idsKey ? settled.read : read;

  const shownMonth = shown.month ?? thisMonth;
  const cards = mergeFinishedCards(
    shown.computers.map((computer, index) => ({
      environmentId: ids[index]!,
      online: isOnline(ids[index]!),
      cards: computer.cards ?? [],
    })),
  ).filter(({ key }) => !working.some((one) => one.key === key));
  const askedKey = asked === null ? null : taskCardKey(asked.environmentId, asked.id);
  const isListed = (key: string) =>
    listed.some((one) => one.key === key) || cards.some((one) => one.key === key);
  const lone = useEnvironmentQuery(
    asked === null || askedKey !== openKey || isListed(askedKey!)
      ? null
      : detail({ environmentId: asked.environmentId, input: { id: asked.id, revision: 0 } }),
  ).data;
  const details = new Map(
    useTaskCardDetails(
      [...working, ...cards].filter(({ key }) => open.has(key) || key === openKey),
    ),
  );
  const entries = [...cards];
  if (lone !== null && asked !== null && askedKey !== null) {
    const { environmentId } = asked;
    entries.push({ key: askedKey, environmentId, online: isOnline(environmentId), card: lone });
    details.set(askedKey, lone);
  }

  const groupByMember = new Map(
    groups.flatMap((group) =>
      group.memberProjects.map(
        (member) => [`${member.environmentId}:${member.id}`, group] as const,
      ),
    ),
  );
  const projects = mergeEarlierProjects(
    ids.map((environmentId, index) => ({
      environmentId,
      projects: counts[index]!.value?.projects ?? [],
    })),
    ({ environmentId, projectId }) => {
      const group = groupByMember.get(`${environmentId}:${projectId}`);
      return group && { key: group.projectKey, title: group.displayName };
    },
  );
  const missing = (answers: ReadonlyArray<{ readonly has: boolean; readonly failed: boolean }>) =>
    answers.flatMap(({ has, failed }, index) =>
      has || (!failed && reachable(index))
        ? []
        : [{ label: known[index]!.label, online: isOnline(ids[index]!) }],
    );

  return {
    status: shown.computers.some((computer) => computer.cards !== null)
      ? loading && settled === null
        ? "loading"
        : "ready"
      : loading
        ? "loading"
        : "failed",
    retry: () => {
      for (const id of ids) {
        appAtomRegistry.refresh(finishedOf(id, utcOffsetMinutes));
        if (month !== null) appAtomRegistry.refresh(finishedOf(id, utcOffsetMinutes, month));
      }
    },
    months:
      working.length === 0
        ? shown.months
        : mergeFinishedMonths([shown, { months: [{ month: thisMonth, count: working.length }] }]),
    shown: picked === EARLIER ? EARLIER : shownMonth,
    onShow: setPicked,
    working: shownMonth === thisMonth ? working : [],
    cards,
    utcOffsetMinutes,
    details,
    open,
    onOpenChange: (key, next) => {
      const keys = new Set(open);
      if (next) keys.add(key);
      else keys.delete(key);
      setOpen(keys);
    },
    missing: missing(
      shown.computers.map((computer) => ({
        has: computer.cards !== null,
        failed: computer.failed,
      })),
    ),
    earlier:
      before === null
        ? null
        : {
            before,
            projects,
            missing: missing(counts.map(({ value, failed }) => ({ has: value !== null, failed }))),
            projectIcon: ({ members }, className) => {
              const { environmentId, projectId } = members[0]!;
              const group = groupByMember.get(`${environmentId}:${projectId}`);
              return group === undefined ? (
                <FolderIcon aria-hidden className={className} />
              ) : (
                <ProjectFavicon project={group} className={className} />
              );
            },
            openThread: (environmentId, threadId) =>
              void navigate({
                to: "/$environmentId/$threadId",
                params: buildThreadRouteParams(scopeThreadRef(environmentId, threadId)),
              }),
            Threads: LiveEarlierThreads,
          },
    entries,
  };
}
