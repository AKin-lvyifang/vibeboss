import { useNavigate } from "@tanstack/react-router";
import type { EnvironmentId, RunId, TasteInjections, ThreadId } from "@t3tools/contracts";
import { part, plural, T, useGT } from "gt-react";
import { ChevronDownIcon, PaletteIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { InlineButton } from "../ui/button";
import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { vibeBossEnvironment } from "../../state/vibeboss";

export type TasteInjectionRun = (typeof TasteInjections.Type)["runs"][number];
export interface TasteInjectionsIndex {
  /** By the run of a user message in this thread. */
  readonly byRun: ReadonlyMap<RunId, TasteInjectionRun>;
  /** By a delegated member's thread: what its first turn brought in. */
  readonly byThread: ReadonlyMap<ThreadId, TasteInjectionRun>;
}

const MAX_IDS = 200;
const EMPTY: TasteInjectionsIndex = { byRun: new Map(), byThread: new Map() };

/**
 * What taste memory this thread's turns and its members' first turns brought in, read in one
 * request each. Recorded once a turn is sent, so both are read again when the thread settles.
 */
export function useTasteInjections(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | null;
  readonly runIds: ReadonlyArray<RunId>;
  readonly childThreadIds: ReadonlyArray<ThreadId>;
  readonly working: boolean;
}): TasteInjectionsIndex {
  const enabled =
    useEnvironmentSettings(input.environmentId, (settings) => settings.tasteMemoryEnabled) === true;
  const runIds = [...new Set(input.runIds)].slice(-MAX_IDS);
  const threadIds = [...new Set(input.childThreadIds)].slice(-MAX_IDS);
  const ownActive = enabled && input.threadId !== null && runIds.length > 0;
  const childActive = enabled && threadIds.length > 0;
  const own = useEnvironmentQuery(
    ownActive && input.threadId !== null
      ? vibeBossEnvironment.tasteTurnInjections({
          environmentId: input.environmentId,
          input: { threadId: input.threadId, runIds },
        })
      : null,
  );
  const children = useEnvironmentQuery(
    childActive
      ? vibeBossEnvironment.tasteTurnInjections({
          environmentId: input.environmentId,
          input: { threadIds },
        })
      : null,
  );
  const { working } = input;
  const refreshOwn = own.refresh;
  const refreshChildren = children.refresh;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the server records a turn's entries after the request that listed it
  useEffect(() => {
    if (working) return;
    refreshOwn();
    refreshChildren();
  }, [working, refreshOwn, refreshChildren]);
  if (!ownActive && !childActive) return EMPTY;
  const ownRuns = ownActive ? (own.data?.runs ?? []) : [];
  const childRuns = childActive ? (children.data?.runs ?? []) : [];
  return {
    byRun: new Map(ownRuns.map((run) => [run.runId, run])),
    byThread: new Map(childRuns.toReversed().map((run) => [run.threadId, run])),
  };
}

const MEMBER_MENTION = /^@[^\s:：·]+/u;

/** The `@member` a delegated task's title starts with, else the whole title. */
export const delegatedMemberName = (title: string) => MEMBER_MENTION.exec(title)?.[0] ?? title;

/**
 * How many taste memory entries a turn brought in; opens in place to list them. Under your
 * message for this thread's turns; under a delegation, with the member, for its first turn.
 */
export function TasteInjectionLine({
  environmentId,
  run,
  member,
}: {
  /** Where the thread runs; the Memory page opens on that environment's list. */
  environmentId: EnvironmentId;
  run: TasteInjectionRun;
  member?: string;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  if (run.entries.length === 0) return null;
  const seconds = (run.latencyMs / 1000).toFixed(1);
  const count = run.entries.length;
  return (
    <div
      className={cn("flex flex-col gap-1 pt-1", member === undefined ? "items-end" : "items-start")}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-muted-foreground text-xs hover:bg-accent hover:text-foreground"
      >
        <PaletteIcon className="size-3" />
        {member === undefined
          ? gt`${plural(
              { count },
              {
                one: "Brought in 1 pitfall memory",
                other: part`Brought in ${{ count }} pitfall memories`,
              },
            )}`
          : gt`Sent to ${{ member }} · ${plural(
              { count },
              { one: "brought in 1", other: part`brought in ${{ count }}` },
            )}`}
        <ChevronDownIcon className={cn("size-3 transition-transform", open && "rotate-180")} />
      </button>
      {open ? (
        <ul className="flex max-w-md flex-col gap-1 rounded-lg border bg-muted/40 px-3 py-2 text-xs">
          {run.entries.map((entry) => (
            <li key={entry.id}>
              <InlineButton
                tone={entry.title === null ? "muted" : "plain"}
                onClick={() =>
                  void navigate({
                    to: "/settings/memory",
                    search: { machine: environmentId, tab: "taste", entry: entry.id },
                  })
                }
              >
                {entry.title ?? <T>Deleted memory</T>}
              </InlineButton>
            </li>
          ))}
          <li className="text-muted-foreground tabular-nums">{gt`Picked in ${{ seconds }} s`}</li>
        </ul>
      ) : null}
    </div>
  );
}
