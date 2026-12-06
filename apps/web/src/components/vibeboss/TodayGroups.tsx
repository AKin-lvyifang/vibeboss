import type {
  EnvironmentId,
  VibeBossTodayGroupRow,
  VibeBossTodayGroupSummary,
  VibeBossTodayState,
} from "@t3tools/contracts";
import { todayStamp } from "./todayTime";
import { T, useGT } from "gt-react";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  MessagesSquareIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

const READ_ORDER: Record<VibeBossTodayGroupRow["kind"], number> = {
  read: 0,
  uncertain: 1,
  pending: 2,
  skipWork: 0,
  skipOther: 1,
};
const byOrder = (a: VibeBossTodayGroupRow, b: VibeBossTodayGroupRow) =>
  READ_ORDER[a.kind] - READ_ORDER[b.kind];
const isSkipped = (row: VibeBossTodayGroupRow) =>
  row.kind === "skipWork" || row.kind === "skipOther";
const total = (rows: ReadonlyArray<VibeBossTodayGroupRow>) =>
  rows.reduce((sum, row) => sum + (row.messageCount ?? 0), 0);
const stamp = todayStamp;

export function GroupReadingButton(props: {
  readonly summary: VibeBossTodayGroupSummary | null;
  readonly onClick: () => void;
}) {
  const gt = useGT();
  const { summary } = props;
  return (
    <Button size="sm" variant="ghost-muted" className="min-w-0 shrink" onClick={props.onClick}>
      <MessagesSquareIcon />
      <span className="truncate">
        {summary === null
          ? gt`Which groups to read`
          : gt`Groups: ${{ read: summary.read }} read · ${{ skipped: summary.skipped }} skipped`}
      </span>
    </Button>
  );
}

/** Read-only: which pinned Lark groups the agent reads, judged against goals and principles. */
export function GroupReadingPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly state: VibeBossTodayState;
  readonly onOpenGoals: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { state } = props;
  const query = useEnvironmentQuery(
    vibeBossEnvironment.todayGroupReading({ environmentId: props.environmentId, input: {} }),
  );
  const { refresh } = query;
  const updatedAt = state.groupSummary?.updatedAt ?? null;
  const lastUpdatedAt = useRef(updatedAt);
  const [readOpen, setReadOpen] = useState(true);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a new judgment landed while the panel is open; read the list again
  useEffect(() => {
    if (lastUpdatedAt.current === updatedAt) return;
    lastUpdatedAt.current = updatedAt;
    refresh();
  }, [updatedAt, refresh]);

  const data = query.data;
  const body = () => {
    if (!state.hasCustomGoals) {
      return (
        <div className="flex flex-col items-start gap-3">
          <p>
            <T>No current focus written yet, so every pinned group is read.</T>
          </p>
          <Button size="sm" variant="outline" onClick={props.onOpenGoals}>
            <T>Write your focus</T>
          </Button>
        </div>
      );
    }
    if (data === null) {
      return query.error !== null && !query.isPending ? (
        <div className="flex flex-col items-start gap-3">
          <p role="alert" className="flex items-start gap-2 break-all text-destructive">
            <CircleAlertIcon className="mt-0.5 size-4 shrink-0" />
            {query.error}
          </p>
          <Button size="sm" variant="outline" onClick={refresh}>
            {gt`Retry`}
          </Button>
        </div>
      ) : (
        <Spinner />
      );
    }
    if (data.window === null && data.groups.length === 0) {
      return (
        <p className="text-muted-foreground">
          <T>After the next extraction, the groups read will be listed here.</T>
        </p>
      );
    }
    const skipped = data.groups.filter(isSkipped).toSorted(byOrder);
    const reading = data.groups.filter((row) => !isSkipped(row)).toSorted(byOrder);
    const thisRound = (rows: ReadonlyArray<VibeBossTodayGroupRow>) =>
      rows.some((row) => row.messageCount === null)
        ? null
        : gt`${{ count: total(rows) }} this round`;
    return (
      <>
        <Label>
          <span className="min-w-0 truncate">
            {data.judgedAt === null
              ? gt`Judged by goals and principles`
              : gt`Judged by goals and principles · ${{ time: stamp(data.judgedAt) }}`}
          </span>
          <Button
            size="xs"
            variant="ghost-muted"
            className="ml-auto shrink-0"
            onClick={props.onOpenGoals}
          >
            {gt({ context: "verb, opens goals and principles" })`Edit`}
            <ChevronRightIcon />
          </Button>
        </Label>
        <Label className="mt-5">
          <T>Always read</T>
        </Label>
        <Row name={gt`Direct messages and @mentions`} count={data.alwaysReadMessages} />
        {skipped.length > 0 ? (
          <>
            <Label className="mt-5">
              <span>{gt`Skipped · ${{ count: skipped.length }} groups`}</span>
              <span className="ml-auto tabular-nums">{thisRound(skipped)}</span>
            </Label>
            {skipped.map((row) => (
              <Row key={row.chatId} name={row.name} count={row.messageCount} reason={row.reason} />
            ))}
          </>
        ) : null}
        {reading.length > 0 ? (
          <>
            <Label className="mt-5">
              <Button
                size="xs"
                variant="ghost-muted"
                className="-ml-2"
                aria-expanded={readOpen}
                onClick={() => setReadOpen(!readOpen)}
              >
                {readOpen ? <ChevronDownIcon /> : <ChevronRightIcon />}
                {gt`Reading · ${{ count: reading.length }} groups`}
              </Button>
              <span className="ml-auto tabular-nums">{thisRound(reading)}</span>
            </Label>
            {readOpen
              ? reading.map((row) => (
                  <Row
                    key={row.chatId}
                    name={row.name}
                    count={row.messageCount}
                    reason={
                      row.reason ??
                      (row.kind === "pending" ? gt`Not judged yet, read for now` : null)
                    }
                  />
                ))
              : null}
          </>
        ) : null}
        {data.quietGroups !== null && data.quietGroups > 0 ? (
          <p className="mt-4 text-muted-foreground text-xs">
            {gt`${{ count: data.quietGroups }} more pinned groups not judged yet; they will be when they get messages.`}
          </p>
        ) : null}
      </>
    );
  };

  return (
    <aside className="flex w-[340px] shrink-0 flex-col border-l bg-background">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b pr-2 pl-4">
        <h2 className="min-w-0 flex-1 truncate font-medium text-sm">{gt`Which groups to read`}</h2>
        <Button size="icon-sm" variant="ghost" aria-label={gt`Close`} onClick={props.onClose}>
          <XIcon />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4 text-sm">{body()}</div>
    </aside>
  );
}

function Label(props: { readonly className?: string; readonly children: React.ReactNode }) {
  return (
    <div
      className={cn(
        "flex min-h-7 items-center gap-2 text-muted-foreground text-xs",
        props.className,
      )}
    >
      {props.children}
    </div>
  );
}

function Row(props: {
  readonly name: string;
  readonly count: number | null;
  readonly reason?: string | null;
}) {
  return (
    <div className="py-1.5">
      <div className="flex items-baseline gap-2">
        <GroupName name={props.name} />
        {props.count !== null && (
          <span className="shrink-0 text-muted-foreground text-xs tabular-nums">{props.count}</span>
        )}
      </div>
      {props.reason ? <p className="mt-0.5 text-muted-foreground text-xs">{props.reason}</p> : null}
    </div>
  );
}

/** The full name on hover, only when the row cuts it off. */
function GroupName(props: { readonly name: string }) {
  const name = useRef<HTMLSpanElement>(null);
  return (
    <Tooltip
      onOpenChange={(open, details) => {
        const shown = name.current;
        if (open && shown !== null && shown.scrollWidth <= shown.clientWidth) details.cancel();
      }}
    >
      <TooltipTrigger render={<span ref={name} className="min-w-0 flex-1 truncate" />}>
        {props.name}
      </TooltipTrigger>
      <TooltipPopup>{props.name}</TooltipPopup>
    </Tooltip>
  );
}
