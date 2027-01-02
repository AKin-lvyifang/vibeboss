import {
  type EarlierProject,
  finishedCardDays,
} from "@t3tools/client-runtime/vibeboss-task-archive";
import type { TaskCardEntry } from "@t3tools/client-runtime/vibeboss-task-cards";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { TaskCard } from "@t3tools/contracts/vibebossTaskCards";
import { part, plural, T, useGT } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { type ComponentType, Fragment, type ReactNode, useState } from "react";

import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuTrigger,
} from "~/components/ui/menu";
import { Spinner } from "~/components/ui/spinner";
import { Button } from "~/components/ui/button";
import { TaskChevron } from "~/components/vibeboss/taskCards/parts";
import taskCss from "~/components/vibeboss/taskCards/taskCards.module.css";
import { localDay, useTaskDates } from "~/components/vibeboss/taskCards/taskDates";
import { TaskPanelCard } from "~/components/vibeboss/taskCards/TaskPanelCard";
import { cn } from "~/lib/utils";
import styles from "./SuperAgentProfile.module.css";

/** In place of a month: what was done before the Super Agent was first opened. */
export const EARLIER = "earlier";

export const EARLIER_PAGE = 20;

export interface EarlierThreadsData {
  readonly threads: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly title: string;
    readonly createdAt: string;
  }>;
  readonly status: "ready" | "loading" | "failed";
  readonly retry: () => void;
}

/** A computer whose share is not in here. */
export interface MissingComputer {
  readonly label: string;
  readonly online: boolean;
}

/** Finished cards and earlier threads of every computer: live ones, or sample data. */
export interface TaskArchive {
  /** loading and failed are for when no computer has answered. */
  readonly status: "ready" | "loading" | "failed";
  readonly retry: () => void;
  readonly months: ReadonlyArray<{ readonly month: string; readonly count: number }>;
  /** The month on the page, such as "2027-01", or `EARLIER`. */
  readonly shown: string;
  readonly onShow: (month: string) => void;
  /** What is being done now, on this month's page only. */
  readonly working: ReadonlyArray<TaskCardEntry>;
  readonly cards: ReadonlyArray<TaskCardEntry>;
  readonly utcOffsetMinutes: number;
  readonly details: ReadonlyMap<string, TaskCard>;
  readonly open: ReadonlySet<string>;
  readonly onOpenChange: (key: string, open: boolean) => void;
  readonly missing: ReadonlyArray<MissingComputer>;
  readonly earlier: {
    readonly before: string;
    readonly projects: ReadonlyArray<EarlierProject>;
    readonly missing: ReadonlyArray<MissingComputer>;
    readonly projectIcon: (project: EarlierProject, className: string) => ReactNode;
    readonly openThread: (environmentId: EnvironmentId, threadId: ThreadId) => void;
    /** Reads the first pages of a project's threads while it is drawn. Always the same component. */
    readonly Threads: ComponentType<{
      readonly before: string;
      readonly project: EarlierProject;
      readonly pages: number;
      readonly children: (data: EarlierThreadsData) => ReactNode;
    }>;
  } | null;
}

function MonthMenu({
  archive,
  earlierCount,
  hasEarlier,
  onShow,
}: {
  readonly archive: TaskArchive;
  readonly earlierCount: number;
  readonly hasEarlier: boolean;
  readonly onShow: (month: string) => void;
}) {
  const gt = useGT();
  const dates = useTaskDates();
  const { shown } = archive;
  const count = archive.working.length + archive.cards.length;
  const earlierLabel = gt({
    context: "in place of a month, what was done before the Super Agent was first opened",
  })`Earlier`;
  // The month on the page keeps its place after its last card went back to work.
  const months =
    shown === EARLIER || archive.months.some(({ month }) => month === shown)
      ? archive.months
      : [...archive.months, { month: shown, count: 0 }].sort((a, b) =>
          b.month.localeCompare(a.month),
        );
  const years = [...Map.groupBy(months, ({ month }) => month.slice(0, 4)).values()];
  const item = (value: string, label: string, count: number) => (
    <MenuRadioItem key={value} value={value} closeOnClick>
      <span className={taskCss.menuRow}>
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <span className="text-xs text-muted-foreground tabular-nums">{count}</span>
        <span className="w-3.5 text-primary">
          <MenuRadioItemIndicator />
        </span>
      </span>
    </MenuRadioItem>
  );
  return (
    <div className={styles.months}>
      <Menu>
        <MenuTrigger render={<button type="button" className={styles.month} />}>
          {shown === EARLIER ? earlierLabel : dates.month(shown)}
          <ChevronDownIcon aria-hidden />
        </MenuTrigger>
        <MenuPopup align="start" sideOffset={2} variant="filters" className="w-52">
          <MenuRadioGroup value={shown} onValueChange={(value: string) => onShow(value)}>
            {years.map((those) => (
              <MenuGroup key={those[0]!.month}>
                <MenuGroupLabel>{dates.year(those[0]!.month)}</MenuGroupLabel>
                {those.map(({ month, count }) => item(month, dates.monthOfYear(month), count))}
              </MenuGroup>
            ))}
            {hasEarlier && (
              <>
                {years.length > 0 && <MenuSeparator />}
                {item(EARLIER, earlierLabel, earlierCount)}
              </>
            )}
          </MenuRadioGroup>
        </MenuPopup>
      </Menu>
      <span className={styles.monthCount}>
        {shown === EARLIER
          ? gt`${plural({ count: earlierCount }, { one: "1 thread", other: part`${{ count: earlierCount }} threads` })}`
          : gt`${plural({ count }, { one: "1 task", other: part`${{ count }} tasks` })}`}
      </span>
    </div>
  );
}

function Missing({ computers }: { readonly computers: ReadonlyArray<MissingComputer> }) {
  const gt = useGT();
  if (computers.length === 0) return null;
  return (
    <div className={styles.missing}>
      {computers.map(({ label: computer, online }) => (
        <p key={computer}>
          {online
            ? gt`What was done on ${{ computer }} could not be read`
            : gt`${{ computer }} is offline. What was done there is missing here`}
        </p>
      ))}
    </div>
  );
}

function Month({ archive }: { readonly archive: TaskArchive }) {
  const gt = useGT();
  const dates = useTaskDates();
  const { working, cards, details, open } = archive;
  if (working.length + cards.length === 0) {
    return (
      <p className={cn(styles.prose, "cursor-auto")}>{gt`Finished tasks go here by themselves.`}</p>
    );
  }
  const row = (entry: TaskCardEntry) => (
    <TaskPanelCard
      key={entry.key}
      archived
      entry={entry}
      detail={details.get(entry.key) ?? null}
      stored={open.has(entry.key) ? 2 : 0}
      onLevelChange={(level) => archive.onOpenChange(entry.key, level > 0)}
    />
  );
  return (
    <>
      {working.length > 0 && (
        <section className={styles.day}>
          <h3>
            <T context="heading over the tasks that are being done now">Under way</T>
          </h3>
          {working.map(row)}
        </section>
      )}
      {finishedCardDays(cards, archive.utcOffsetMinutes).map(({ day, entries }) => (
        <section key={day} className={styles.day}>
          <time dateTime={day}>{dates.longDay(day)}</time>
          {entries.map(row)}
        </section>
      ))}
    </>
  );
}

function EarlierProjectRow({
  project,
  earlier,
}: {
  readonly project: EarlierProject;
  readonly earlier: NonNullable<TaskArchive["earlier"]>;
}) {
  const gt = useGT();
  const dates = useTaskDates();
  const [open, setOpen] = useState(false);
  const [pages, setPages] = useState(1);
  const { Threads } = earlier;
  return (
    <article className={styles.shelf}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        {earlier.projectIcon(project, styles.shelfIcon!)}
        <b dir="auto">{project.title}</b>
        <span>{project.count}</span>
        <TaskChevron open={open} />
      </button>
      {open && (
        <div className={styles.threads}>
          <Threads before={earlier.before} project={project} pages={pages}>
            {({ threads, status, retry }) => {
              const rest = project.count - threads.length;
              return (
                <>
                  {threads.map(({ environmentId, threadId, title, createdAt }) => (
                    <button
                      key={`${environmentId}:${threadId}`}
                      type="button"
                      className={styles.thread}
                      onClick={() => earlier.openThread(environmentId, threadId)}
                    >
                      <span dir="auto">{title}</span>
                      <time dateTime={createdAt}>{dates.day(localDay(createdAt))}</time>
                    </button>
                  ))}
                  {status === "loading" ? (
                    <span className={styles.threadsWait}>
                      <Spinner size="sm" tone="muted" />
                    </span>
                  ) : status === "failed" ? (
                    <button type="button" className={taskCss.restButton} onClick={retry}>
                      <T>Try again</T>
                    </button>
                  ) : rest > 0 && threads.length >= pages * EARLIER_PAGE ? (
                    <button
                      type="button"
                      className={taskCss.restButton}
                      onClick={() => setPages(pages + 1)}
                    >
                      {gt({ context: "button, shows the rest of a list" })`${{ count: rest }} more`}
                    </button>
                  ) : null}
                </>
              );
            }}
          </Threads>
        </div>
      )}
    </article>
  );
}

/** The third chapter: tasks by month, with what is being done on top, and under Earlier what came before the Super Agent. */
export function StoryChapter({
  archive,
  passages,
  onShow,
}: {
  readonly archive: TaskArchive;
  /** What the Super Agent wrote down about earlier work. Null when there is none. */
  readonly passages: ReactNode;
  readonly onShow: (month: string) => void;
}) {
  const { earlier, shown, status } = archive;
  const projects = earlier?.projects ?? [];
  const earlierCount = projects.reduce((sum, { count }) => sum + count, 0);
  const hasEarlier = passages !== null || projects.length > 0 || shown === EARLIER;
  const menu = (
    <MonthMenu
      archive={archive}
      earlierCount={earlierCount}
      hasEarlier={hasEarlier}
      onShow={onShow}
    />
  );
  if (shown === EARLIER) {
    return (
      <>
        {menu}
        {passages}
        {projects.length > 0 && (
          <section className={cn(styles.group, styles.shelves)}>
            <h3>
              <T context="threads from before the Super Agent was first opened">Earlier threads</T>
            </h3>
            {projects.map((project) => (
              <EarlierProjectRow key={project.key} project={project} earlier={earlier!} />
            ))}
          </section>
        )}
        <Missing computers={earlier?.missing ?? []} />
      </>
    );
  }
  if (status === "loading") {
    return [0, 1, 2, 3].map((line) => (
      <div key={line} aria-hidden className={cn(styles.prose, styles.blank)} />
    ));
  }
  return (
    <>
      {(archive.months.length > 0 || hasEarlier) && menu}
      {status === "failed" ? (
        <div className={styles.notice} role="alert">
          <div className={cn(styles.prose, "cursor-auto")}>
            <T>Tasks could not be loaded</T>
          </div>
          <Button variant="outline" onClick={archive.retry}>
            <T>Try again</T>
          </Button>
        </div>
      ) : (
        <Fragment key={shown}>
          <Month archive={archive} />
          <Missing computers={archive.missing} />
        </Fragment>
      )}
    </>
  );
}
