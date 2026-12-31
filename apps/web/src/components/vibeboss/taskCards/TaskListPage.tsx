import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { TaskCard, TaskCardKind } from "@t3tools/contracts/vibebossTaskCards";
import {
  EMPTY_TASK_CARD_FILTER,
  TASK_CARD_SEGMENTS,
  TASK_CARD_SORTS,
  type TaskCardBoard,
  type TaskCardEntry,
  type TaskCardFilter,
  type TaskCardLevel,
  type TaskCardSegment,
  type TaskCardSort,
} from "@t3tools/client-runtime/vibeboss-task-cards";
import { taskCardKindLabel } from "@t3tools/client-runtime/vibeboss-task-card-text";
import { msg, part, plural, T, useGT, useMessages } from "gt-react";
import { CircleCheckIcon, ServerIcon } from "lucide-react";

import { EnvironmentMachineIcon } from "~/components/EnvironmentMachineIcon";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuTrigger,
} from "~/components/ui/menu";
import { Spinner } from "~/components/ui/spinner";

import { TASK_KIND_ICONS, TaskChevron } from "./parts";
import css from "./taskCards.module.css";
import { type TaskCardMachine, useTaskCardHost } from "./taskCardHost";
import { TaskPanelCard, TaskProjectIcon, TaskQuestionCard } from "./TaskPanelCard";

export interface TaskListView {
  readonly filter: TaskCardFilter;
  readonly segment: TaskCardSegment;
  readonly sort: TaskCardSort;
  readonly waitingOpen: boolean;
  /** How far the user opened each card, by key. */
  readonly levels: Readonly<Record<string, TaskCardLevel>>;
}
export const INITIAL_TASK_LIST_VIEW: TaskListView = {
  filter: EMPTY_TASK_CARD_FILTER,
  segment: "all",
  sort: "needsUser",
  waitingOpen: false,
  levels: {},
};

export interface TaskListPageProps {
  readonly board: TaskCardBoard;
  readonly view: TaskListView;
  readonly onViewChange: (change: Partial<TaskListView>) => void;
  /** Computers whose tasks are listed, this one first. */
  readonly machines: ReadonlyArray<TaskCardMachine & { readonly environmentId: EnvironmentId }>;
  readonly details: ReadonlyMap<string, TaskCard>;
  /** loading and failed are for when there is no list to show yet. */
  readonly status: "ready" | "loading" | "failed";
  readonly onRetry: () => void;
  readonly onSettleAll: (entries: ReadonlyArray<TaskCardEntry>) => void;
  readonly answeringQuestion: string | null;
  readonly onAnswerQuestion: (questionId: string, optionId: string) => void;
  /** Opens the menu from outside, for the comparison page. */
  readonly defaultMenuOpen?: boolean;
}

const SEGMENT_LABELS = {
  all: msg({ context: "all tasks" })`All`,
  confirm: msg({ context: "task card status" })`Needs answer`,
  running: msg({ context: "task card status" })`In progress`,
  check: msg({ context: "task card status" })`Needs review`,
} satisfies Record<TaskCardSegment, unknown>;
const SORT_LABELS = {
  needsUser: msg("Waiting for you first"),
  size: msg("Large tasks first"),
  recent: msg("Latest change first"),
} satisfies Record<TaskCardSort, unknown>;

const toggled = <V,>(values: ReadonlyArray<V>, value: V) =>
  values.includes(value) ? values.filter((other) => other !== value) : [...values, value];

function ListMenu(props: TaskListPageProps) {
  const { board, view, machines } = props;
  const { filter, sort } = view;
  const gt = useGT();
  const m = useMessages();
  const machine = machines.find((one) => one.environmentId === filter.environmentId);
  const filters = filter.kinds.length + filter.projects.length;
  const everywhere = gt`All computers`;
  const offline = gt({ context: "computer is not connected" })`Offline`;
  const total = [...board.environmentCounts.values()].reduce((sum, count) => sum + count, 0);
  const setFilter = (change: Partial<TaskCardFilter>) =>
    props.onViewChange({ filter: { ...filter, ...change } });
  return (
    <Menu defaultOpen={props.defaultMenuOpen ?? false}>
      <MenuTrigger
        render={
          <button
            type="button"
            className={css.filter}
            aria-label={gt`Computer, order and filters`}
          />
        }
      >
        {machine === undefined ? (
          <ServerIcon aria-hidden />
        ) : (
          <EnvironmentMachineIcon kind={machine.kind} aria-hidden />
        )}
        <span className="truncate">{machine?.label ?? everywhere}</span>
        {filters > 0 && (
          <b>
            {gt`${plural({ filters }, { one: "1 filter", other: part`${{ filters }} filters` })}`}
          </b>
        )}
        <TaskChevron open={false} />
      </MenuTrigger>
      <MenuPopup align="end" sideOffset={2} variant="filters">
        <MenuRadioGroup
          value={filter.environmentId ?? ""}
          onValueChange={(value: string) =>
            setFilter({
              environmentId:
                machines.find((one) => one.environmentId === value)?.environmentId ?? null,
            })
          }
        >
          {[null, ...machines].map((one) => {
            const id = one?.environmentId ?? "";
            return (
              <MenuRadioItem key={id} value={id} closeOnClick>
                <span className={css.menuRow}>
                  {one === null ? (
                    <ServerIcon aria-hidden />
                  ) : (
                    <EnvironmentMachineIcon kind={one.kind} aria-hidden />
                  )}
                  <span className="min-w-0 flex-1 truncate">
                    {one?.label ?? everywhere}
                    {one !== null && !one.online && (
                      <span className="ms-1.5 text-xs text-muted-foreground">{offline}</span>
                    )}
                  </span>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {one === null ? total : (board.environmentCounts.get(one.environmentId) ?? 0)}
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
          onValueChange={(value: TaskCardSort) => props.onViewChange({ sort: value })}
        >
          <MenuGroupLabel>
            <T context="order of a list">Sort</T>
          </MenuGroupLabel>
          {TASK_CARD_SORTS.map((value) => (
            <MenuRadioItem key={value} value={value} closeOnClick>
              <span className={css.menuRow}>
                <span className="min-w-0 flex-1 truncate">{m(SORT_LABELS[value])}</span>
                <MenuRadioItemIndicator />
              </span>
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
        {board.kinds.length > 0 && (
          <>
            <MenuSeparator />
            <MenuGroup>
              <MenuGroupLabel>
                <T>Kind</T>
              </MenuGroupLabel>
              <div className="grid grid-cols-2 gap-x-0.5">
                {board.kinds.map((kind: TaskCardKind) => {
                  const Icon = TASK_KIND_ICONS[kind];
                  return (
                    <MenuCheckboxItem
                      key={kind}
                      checked={filter.kinds.includes(kind)}
                      indicatorPlacement="end"
                      onCheckedChange={() => setFilter({ kinds: toggled(filter.kinds, kind) })}
                    >
                      <span className={css.menuRow}>
                        <Icon aria-hidden />
                        <span className="truncate">{taskCardKindLabel(kind, m)}</span>
                      </span>
                    </MenuCheckboxItem>
                  );
                })}
              </div>
            </MenuGroup>
            <MenuGroup>
              <MenuGroupLabel>
                <T>Project</T>
              </MenuGroupLabel>
              {board.projects.map(({ title, entry }) => (
                <MenuCheckboxItem
                  key={title}
                  checked={filter.projects.includes(title)}
                  indicatorPlacement="end"
                  onCheckedChange={() => setFilter({ projects: toggled(filter.projects, title) })}
                >
                  <span className={css.menuRow}>
                    <TaskProjectIcon entry={entry} className="size-3.5 rounded-sm" />
                    <span className="truncate" dir="auto">
                      {title}
                    </span>
                  </span>
                </MenuCheckboxItem>
              ))}
            </MenuGroup>
          </>
        )}
        {filters > 0 && (
          <>
            <MenuSeparator />
            <MenuItem onClick={() => setFilter({ kinds: [], projects: [] })}>
              <T>Clear filters</T>
            </MenuItem>
          </>
        )}
      </MenuPopup>
    </Menu>
  );
}

function Segments(props: TaskListPageProps) {
  const gt = useGT();
  const m = useMessages();
  const { board, view } = props;
  return (
    <div className={css.segments} role="tablist" aria-label={gt`Show by status`}>
      {TASK_CARD_SEGMENTS.map((segment) => {
        const selected = view.segment === segment;
        const count = board.segments[segment];
        return (
          <button
            key={segment}
            type="button"
            role="tab"
            aria-selected={selected}
            onClick={() => props.onViewChange({ segment })}
          >
            {selected && <i className={css.thumb} data-motion="thumb:segment" />}
            <span>
              {m(SEGMENT_LABELS[segment])}
              {count > 0 && <b>{count}</b>}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function ListNotice(props: TaskListPageProps) {
  const { board, view } = props;
  const gt = useGT();
  const { hiddenCount: count } = board;
  const { segment } = view;
  const showAll = (
    <button
      type="button"
      className={css.textAction}
      data-tone="info"
      onClick={() => props.onViewChange({ filter: EMPTY_TASK_CARD_FILTER })}
    >
      <T context="clear the filters of a list">Show all</T>
    </button>
  );
  if (count > 0) {
    const text = {
      all: gt`${plural({ count }, { one: "1 more waits for you", other: part`${{ count }} more wait for you` })} outside this selection`,
      confirm: gt`${plural({ count }, { one: "1 more needs an answer", other: part`${{ count }} more need an answer` })} outside this selection`,
      running: gt`${{ count }} more in progress outside this selection`,
      check: gt`${plural({ count }, { one: "1 more needs review", other: part`${{ count }} more need review` })} outside this selection`,
    }[segment];
    return (
      <div className={css.notice} data-motion="notice:hidden">
        <span>{text}</span>
        {showAll}
      </div>
    );
  }
  if (board.items.length > 0) return null;
  if (props.status !== "ready") {
    return (
      <div className={css.notice} data-motion="notice:status">
        {props.status === "loading" ? (
          <>
            <Spinner size="sm" tone="muted" />
            <span>
              <T>Loading tasks</T>
            </span>
          </>
        ) : (
          <>
            <span>
              <T>Tasks could not be loaded</T>
            </span>
            <button
              type="button"
              className={css.textAction}
              data-tone="info"
              onClick={props.onRetry}
            >
              <T>Try again</T>
            </button>
          </>
        )}
      </div>
    );
  }
  return (
    <div className={css.notice} data-motion="notice:empty">
      {segment !== "all" ? (
        <span>
          {
            {
              confirm: gt`No tasks need an answer`,
              running: gt`No tasks are in progress`,
              check: gt`No tasks need review`,
            }[segment]
          }
        </span>
      ) : board.filtered ? (
        <>
          <span>
            <T>No tasks in this selection</T>
          </span>
          {showAll}
        </>
      ) : (
        <>
          <CircleCheckIcon aria-hidden />
          <span>
            <T>Nothing is being worked on</T>
          </span>
        </>
      )}
    </div>
  );
}

/** Every task on every connected computer: what needs the user, what goes on, what waits, what is done. */
export function TaskListPage(props: TaskListPageProps) {
  const { board, details, view } = props;
  const { may, machine } = useTaskCardHost();
  const setLevel = (key: string) => (level: TaskCardLevel) =>
    props.onViewChange({ levels: { ...view.levels, [key]: level } });
  const rows = (entries: ReadonlyArray<TaskCardEntry>) =>
    entries.map((entry) => (
      <TaskPanelCard
        key={entry.key}
        row
        entry={entry}
        detail={details.get(entry.key) ?? null}
        stored={view.levels[entry.key]}
        onLevelChange={setLevel(entry.key)}
      />
    ));
  const settleable = board.finished.filter(
    (entry) => machine(entry.environmentId).online && may(entry, "settle"),
  );
  return (
    <div className={css.page} data-motion-box data-touch-controls>
      <section>
        <div className={css.sectionHead} data-motion="head:tasks">
          <h3>
            <T>Tasks</T>
          </h3>
          {board.segments.all > 0 && (
            <span key={board.segments.all} className={css.count}>
              {board.segments.all}
            </span>
          )}
          <div className={css.spring} />
          <ListMenu {...props} />
        </div>
        <Segments {...props} />
        {board.items.map((item) => {
          const first = item.key === board.firstKey;
          return item.kind === "card" ? (
            <TaskPanelCard
              key={item.key}
              entry={item.entry}
              detail={details.get(item.key) ?? null}
              number={item.number}
              first={first}
              stored={view.levels[item.key]}
              onLevelChange={setLevel(item.key)}
            />
          ) : (
            <TaskQuestionCard
              key={item.key}
              question={item.question}
              number={item.number}
              first={first}
              stored={view.levels[item.key]}
              busy={props.answeringQuestion === item.question.id}
              onLevelChange={setLevel(item.key)}
              onAnswer={(optionId) => props.onAnswerQuestion(item.question.id, optionId)}
            />
          );
        })}
        <ListNotice {...props} />
        {board.waiting.length > 0 && (
          <>
            <button
              type="button"
              className={css.waitingHead}
              data-motion="head:waiting"
              aria-expanded={view.waitingOpen}
              onClick={() => props.onViewChange({ waitingOpen: !view.waitingOpen })}
            >
              <TaskChevron open={view.waitingOpen} />
              <T context="task card status">Waiting</T>
              <span>{board.waiting.length}</span>
            </button>
            {view.waitingOpen && (
              <div className={css.group} data-motion="group:waiting">
                {rows(board.waiting)}
              </div>
            )}
          </>
        )}
      </section>
      {board.finished.length > 0 && (
        <section>
          <div className={css.sectionHead} data-motion="head:finished">
            <h3>
              <T context="task card status">Done</T>
            </h3>
            <span key={board.finished.length} className={css.count}>
              {board.finished.length === board.finishedTotal ? (
                board.finishedTotal
              ) : (
                <>
                  {board.finished.length}/{board.finishedTotal}
                </>
              )}
            </span>
            <div className={css.spring} />
            {settleable.length > 1 && (
              <button
                type="button"
                className={css.textAction}
                onClick={() => props.onSettleAll(settleable)}
              >
                <T context="put finished work away">Settle all</T>
              </button>
            )}
          </div>
          <div className={css.group} data-motion="group:finished">
            {rows(board.finished)}
          </div>
        </section>
      )}
    </div>
  );
}
