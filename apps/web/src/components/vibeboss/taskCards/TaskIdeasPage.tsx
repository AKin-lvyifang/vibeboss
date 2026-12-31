import type {
  TaskCard,
  TaskCardPriority,
  TaskCardSize,
} from "@t3tools/contracts/vibebossTaskCards";
import {
  EMPTY_TASK_IDEA_FILTER,
  TASK_CARD_PRIORITIES,
  TASK_IDEA_SORTS,
  type TaskCardEntry,
  type TaskCardLevel,
  type TaskIdeaBoard,
  type TaskIdeaFilter,
  taskIdeaMentionedAt,
  taskIdeaPriority,
  type TaskIdeaSort,
  taskIdeaTakenBack,
} from "@t3tools/client-runtime/vibeboss-task-cards";
import { msg, T, useGT, useMessages } from "gt-react";
import {
  FolderIcon,
  type LucideIcon,
  SignalHighIcon,
  SignalLowIcon,
  SignalMediumIcon,
} from "lucide-react";

import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuGroupLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuTrigger,
} from "~/components/ui/menu";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Spinner } from "~/components/ui/spinner";
import { cn } from "~/lib/utils";

import {
  TaskChevron,
  TaskKindTag,
  TaskOfflineNote,
  TaskSizeLights,
  useTaskProjectName,
} from "./parts";
import css from "./taskCards.module.css";
import { type TaskCardCommand, useTaskCardHost } from "./taskCardHost";
import { localDay, useTaskDates } from "./taskDates";
import { TaskProjectIcon } from "./TaskPanelCard";
import { TaskChoice, TaskSegments } from "./TaskSegments";
import { useFactFold } from "./useFactFold";

export interface TaskIdeasView {
  readonly filter: TaskIdeaFilter;
  readonly sort: TaskIdeaSort;
  /** An idea to bring into view, once. */
  readonly reveal: string | null;
}
export interface TaskIdeasPageProps {
  readonly board: TaskIdeaBoard;
  readonly view: TaskIdeasView;
  readonly onViewChange: (change: Partial<TaskIdeasView>) => void;
  readonly levels: Readonly<Record<string, TaskCardLevel>>;
  readonly onLevelChange: (key: string, level: TaskCardLevel) => void;
  readonly details: ReadonlyMap<string, TaskCard>;
  /** loading and failed are for when there is no list to show yet. */
  readonly status: "ready" | "loading" | "failed";
  readonly onRetry: () => void;
  /** Opens the menu from outside, for the comparison page. */
  readonly defaultMenuOpen?: boolean;
}

const PRIORITY_ICONS: Record<TaskCardPriority, LucideIcon> = {
  high: SignalHighIcon,
  medium: SignalMediumIcon,
  low: SignalLowIcon,
};
const PRIORITY_NAMES = {
  high: msg({ context: "how important an idea is" })`High priority`,
  medium: msg({ context: "how important an idea is" })`Medium priority`,
  low: msg({ context: "how important an idea is" })`Low priority`,
} satisfies Record<TaskCardPriority, unknown>;
const PRIORITY_LEVELS = {
  high: msg({ context: "how important an idea is" })`High`,
  medium: msg({ context: "how important an idea is" })`Medium`,
  low: msg({ context: "how important an idea is" })`Low`,
} satisfies Record<TaskCardPriority, unknown>;
const SIZES: ReadonlyArray<TaskCardSize> = ["small", "medium", "large"];
const SIZE_LEVELS = {
  small: msg({ context: "how large a task is" })`Small`,
  medium: msg({ context: "how large a task is" })`Medium`,
  large: msg({ context: "how large a task is" })`Large`,
} satisfies Record<TaskCardSize, unknown>;
const SORT_LABELS = {
  priority: msg("High priority first"),
  recent: msg("Mentioned last first"),
  size: msg("Small tasks first"),
} satisfies Record<TaskIdeaSort, unknown>;

function IdeaFields({ entry }: { readonly entry: TaskCardEntry }) {
  const gt = useGT();
  const m = useMessages();
  const host = useTaskCardHost();
  const { card, environmentId } = entry;
  const { idea, projectId } = card;
  const none = gt`No project`;
  const name = useTaskProjectName(card);
  const disabled =
    !host.machine(environmentId).online || host.isBusy(entry) || !host.may(entry, "saveIdea");
  const save = (change: Extract<TaskCardCommand, { kind: "saveIdea" }>["change"]) =>
    host.run(entry, { kind: "saveIdea", change });
  const projects = host.projectsOf(entry);
  // An idea can belong to a project that was put away since.
  const listed = projectId === null || projects.some(({ id }) => id === projectId);
  const items = [
    ...(listed ? [] : [{ value: projectId as string, label: name }]),
    ...projects.map(({ id, title }) => ({ value: id as string, label: title })),
    { value: "", label: none },
  ];
  const why = idea?.priorityPinned
    ? gt`You set this, so it stays`
    : taskIdeaTakenBack(card)
      ? gt`You took it back before it got going`
      : (idea?.priorityReason ?? "");
  return (
    <>
      <span>
        <T>Project</T>
      </span>
      <Select
        items={items}
        value={projectId ?? ""}
        disabled={disabled}
        onValueChange={(value) =>
          save({ projectId: projects.find(({ id }) => id === value)?.id ?? null })
        }
      >
        <SelectTrigger
          size="compact"
          className="w-auto max-w-50 min-w-0 justify-self-start"
          aria-label={gt`Which project it belongs to`}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectPopup alignItemWithTrigger={false}>
          {items.map(({ value, label }) => (
            <SelectItem key={value} value={value}>
              <span dir="auto">{label}</span>
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
      <span>
        <T context="how large a task is">Size</T>
      </span>
      <TaskChoice
        label={gt({ context: "how large a task is" })`Size`}
        value={card.size}
        disabled={disabled}
        options={SIZES.map((value) => ({
          value,
          label: m(SIZE_LEVELS[value]),
          icon: <TaskSizeLights size={value} />,
        }))}
        onChange={(size) => save({ size })}
      />
      <span>
        <T context="how important an idea is">Priority</T>
      </span>
      <div>
        <TaskChoice
          label={gt({ context: "how important an idea is" })`Priority`}
          value={taskIdeaPriority(card)}
          disabled={disabled}
          options={TASK_CARD_PRIORITIES.map((value) => ({
            value,
            label: m(PRIORITY_LEVELS[value]),
          }))}
          onChange={(priority) => save({ priority })}
        />
        {why !== "" && <small dir="auto">{why}</small>}
      </div>
    </>
  );
}

function IdeaButtons({ entry }: { readonly entry: TaskCardEntry }) {
  const host = useTaskCardHost();
  const busy = host.isBusy(entry);
  if (!host.machine(entry.environmentId).online) return <TaskOfflineNote entry={entry} />;
  return (
    <>
      <Button
        size="card-text"
        variant="ghost-muted"
        disabled={busy || !host.may(entry, "removeIdea")}
        onClick={() => host.run(entry, { kind: "removeIdea" })}
      >
        <T context="take an idea off the list">Remove</T>
      </Button>
      <span className={css.spring} />
      <Button
        size="card"
        variant="outline"
        disabled={busy || !host.may(entry, "move")}
        onClick={() => host.run(entry, { kind: "move", to: "later" })}
      >
        <T>When there is time</T>
      </Button>
      <Button
        size="card"
        disabled={busy || !host.may(entry, "dispatch")}
        onClick={() => {
          // Work of this size shows its card first; "Send out" is there.
          if (entry.card.asksAt.includes("dispatch")) host.openDetails(entry);
          else host.run(entry, { kind: "dispatch" });
        }}
      >
        <T>Start now</T>
      </Button>
    </>
  );
}

/** Something mentioned that nobody works on yet. One click opens it, the next one closes it. */
function TaskIdeaPanelCard(props: {
  readonly entry: TaskCardEntry;
  readonly detail: TaskCard | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** Set on the one to bring into view. */
  readonly onReveal: (() => void) | null;
}) {
  const { entry, detail, open, onReveal } = props;
  const { card } = entry;
  const { title } = card;
  const gt = useGT();
  const m = useMessages();
  const dates = useTaskDates();
  const host = useTaskCardHost();
  const factRow = useFactFold();
  const project = useTaskProjectName(card);
  const priority = taskIdeaPriority(card);
  const PriorityIcon = PRIORITY_ICONS[priority];
  const priorityName = m(PRIORITY_NAMES[priority]);
  const day = dates.day(localDay(taskIdeaMentionedAt(card)));
  return (
    <article
      ref={
        onReveal === null
          ? undefined
          : (element) => {
              if (element === null) return;
              element.scrollIntoView({ block: "nearest" });
              onReveal();
            }
      }
      className={cn(css.card, !host.machine(entry.environmentId).online && css.offline)}
      data-level={open ? 2 : 0}
      data-motion={`card:${entry.key}`}
    >
      <div className={css.head}>
        <button
          type="button"
          className={css.hit}
          aria-expanded={open}
          aria-label={open ? gt`Collapse: ${{ title }}` : gt`Expand: ${{ title }}`}
          onClick={() => props.onOpenChange(!open)}
        />
        <div className={css.titleRow}>
          <TaskSizeLights size={card.size} />
          <span className={css.title} dir="auto">
            {title}
          </span>
          <span className={css.mentioned}>
            {taskIdeaTakenBack(card) ? gt`Taken back, not started` : gt`Mentioned ${{ day }}`}
          </span>
        </div>
        <div ref={factRow} className={css.factRow}>
          <TaskProjectIcon entry={entry} className={css.projectIcon!} />
          <SharedTooltipTrigger
            label={project}
            render={<span className={css.project} data-fact="project" dir="auto" />}
          >
            {project}
          </SharedTooltipTrigger>
          <SharedTooltipTrigger
            label={priorityName}
            render={
              <span
                className={css.tag}
                data-fact="priority"
                data-strong={priority === "high" || undefined}
              />
            }
          >
            <PriorityIcon aria-hidden />
            <span>{priorityName}</span>
          </SharedTooltipTrigger>
          <TaskKindTag kind={card.kind} />
          <span className={css.spring} />
          <TaskChevron open={open} />
        </div>
      </div>
      {open && (
        <>
          <div className={cn(css.section, css.ideaText)}>
            {detail === null ? (
              <Spinner size="sm" tone="muted" />
            ) : (
              <p dir="auto">{detail.quote === null ? detail.description : `“${detail.quote}”`}</p>
            )}
            {card.idea !== null && card.idea.findings.length > 0 && (
              <ul>
                {card.idea.findings.map((finding) => (
                  <li key={finding} dir="auto">
                    {finding}
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className={cn(css.section, css.ideaFields)}>
            <IdeaFields entry={entry} />
          </div>
          <div className={cn(css.section, css.ideaFoot)}>
            <IdeaButtons entry={entry} />
          </div>
        </>
      )}
    </article>
  );
}

function IdeasMenu(props: TaskIdeasPageProps) {
  const { board, view } = props;
  const { filter, sort } = view;
  const gt = useGT();
  const m = useMessages();
  const everywhere = gt`All projects`;
  const none = gt`No project`;
  const chosen = board.projects.find(({ title }) => title === filter.project);
  return (
    <Menu defaultOpen={props.defaultMenuOpen ?? false}>
      <MenuTrigger
        render={<button type="button" className={css.filter} aria-label={gt`Project and order`} />}
      >
        {chosen === undefined ? (
          <FolderIcon aria-hidden />
        ) : (
          <TaskProjectIcon entry={chosen.entry} className="size-3.5 rounded-sm" />
        )}
        <span className="truncate" dir="auto">
          {filter.project === null ? everywhere : filter.project || none}
        </span>
        <TaskChevron open={false} />
      </MenuTrigger>
      <MenuPopup align="end" sideOffset={8} variant="filters">
        <MenuRadioGroup
          value={filter.project === null ? "all" : `project:${filter.project}`}
          onValueChange={(value: string) =>
            props.onViewChange({
              filter: {
                ...filter,
                project: value === "all" ? null : value.slice("project:".length),
              },
            })
          }
        >
          {[null, ...board.projects].map((project) => {
            const value = project === null ? "all" : `project:${project.title}`;
            return (
              <MenuRadioItem key={value} value={value} closeOnClick>
                <span className={css.menuRow}>
                  {project === null ? (
                    <FolderIcon aria-hidden />
                  ) : (
                    <TaskProjectIcon entry={project.entry} className="size-3.5 rounded-sm" />
                  )}
                  <span className="min-w-0 flex-1 truncate" dir="auto">
                    {project === null ? everywhere : project.title || none}
                  </span>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {project === null ? board.total : project.count}
                  </span>
                  <span className="w-3.5">
                    <MenuRadioItemIndicator />
                  </span>
                </span>
              </MenuRadioItem>
            );
          })}
        </MenuRadioGroup>
        <MenuSeparator />
        <MenuRadioGroup
          value={sort}
          onValueChange={(value: TaskIdeaSort) => props.onViewChange({ sort: value })}
        >
          <MenuGroupLabel>
            <T context="order of a list">Sort</T>
          </MenuGroupLabel>
          {TASK_IDEA_SORTS.map((value) => (
            <MenuRadioItem key={value} value={value} closeOnClick>
              <span className={css.menuRow}>
                <span className="min-w-0 flex-1 truncate">{m(SORT_LABELS[value])}</span>
                <MenuRadioItemIndicator />
              </span>
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

function IdeasNotice(props: TaskIdeasPageProps) {
  const { board, status } = props;
  if (board.total > 0) {
    return (
      <div className={css.notice} data-motion="notice:ideas">
        <span>
          <T>No ideas in this selection</T>
        </span>
        <button
          type="button"
          className={css.textAction}
          data-tone="info"
          onClick={() => props.onViewChange({ filter: EMPTY_TASK_IDEA_FILTER })}
        >
          <T context="clear the filters of a list">Show all</T>
        </button>
      </div>
    );
  }
  return (
    <div className={css.notice} data-motion="notice:ideas">
      {status === "loading" && <Spinner size="sm" tone="muted" />}
      <span>
        {status === "loading" ? (
          <T>Loading ideas</T>
        ) : status === "failed" ? (
          <T>Ideas could not be loaded</T>
        ) : (
          <T>No ideas yet. Mention one in the conversation on the left and it is kept here</T>
        )}
      </span>
      {status === "failed" && (
        <button type="button" className={css.textAction} data-tone="info" onClick={props.onRetry}>
          <T>Try again</T>
        </button>
      )}
    </div>
  );
}

/** Everything that was mentioned and not decided yet, from every connected computer. */
export function TaskIdeasPage(props: TaskIdeasPageProps) {
  const { board, view, levels } = props;
  const gt = useGT();
  const m = useMessages();
  return (
    <div className={css.page} data-motion-box data-touch-controls>
      <section>
        <div className={css.ideaBar}>
          <TaskSegments
            name="priority"
            label={gt`Show by priority`}
            value={view.filter.priority ?? "all"}
            options={(["all", ...TASK_CARD_PRIORITIES] as const).map((value) => {
              const Icon = value === "all" ? null : PRIORITY_ICONS[value];
              return {
                value,
                label:
                  value === "all" ? gt({ context: "all ideas" })`All` : m(PRIORITY_LEVELS[value]),
                icon: Icon && <Icon aria-hidden />,
                count: board.counts[value],
              };
            })}
            onChange={(value) =>
              props.onViewChange({
                filter: { ...view.filter, priority: value === "all" ? null : value },
              })
            }
          />
          <span className={css.spring} />
          <IdeasMenu {...props} />
        </div>
        {board.items.map((entry) => (
          <TaskIdeaPanelCard
            key={entry.key}
            entry={entry}
            detail={props.details.get(entry.key) ?? null}
            open={levels[entry.key] === 2}
            onOpenChange={(open) => props.onLevelChange(entry.key, open ? 2 : 0)}
            onReveal={view.reveal === entry.key ? () => props.onViewChange({ reveal: null }) : null}
          />
        ))}
        {board.items.length === 0 && <IdeasNotice {...props} />}
      </section>
    </div>
  );
}
