import type { EnvironmentId, RunId, TasteInjections, ThreadId } from "@t3tools/contracts";
import { part, plural, T, useGT } from "gt-react";
import { ChevronDownIcon, PaletteIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { vibeBossEnvironment } from "../../state/vibeboss";

export type TasteInjectionRun = (typeof TasteInjections.Type)["runs"][number];
export type TasteInjectionsByRun = ReadonlyMap<RunId, TasteInjectionRun>;

const MAX_RUNS = 200;
const EMPTY: TasteInjectionsByRun = new Map();

/**
 * What taste memory each of a thread's turns brought in, read for all its turns in one request.
 * Recorded once a turn is sent, so the answer is read again when the thread settles.
 */
export function useTasteInjections(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | null;
  readonly runIds: ReadonlyArray<RunId>;
  readonly working: boolean;
}): TasteInjectionsByRun {
  const enabled =
    useEnvironmentSettings(input.environmentId, (settings) => settings.tasteMemoryEnabled) === true;
  const runIds = [...new Set(input.runIds)].slice(-MAX_RUNS);
  const active = enabled && input.threadId !== null && runIds.length > 0;
  const query = useEnvironmentQuery(
    active && input.threadId !== null
      ? vibeBossEnvironment.tasteTurnInjections({
          environmentId: input.environmentId,
          input: { threadId: input.threadId, runIds },
        })
      : null,
  );
  const { working } = input;
  const { refresh } = query;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the server records a turn's entries after the request that listed it
  useEffect(() => {
    if (!working) refresh();
  }, [working, refresh]);
  if (!active || query.data === null) return EMPTY;
  return new Map(query.data.runs.map((run) => [run.runId, run]));
}

/** Under a message: how many taste memory entries its turn brought in; opens to list them. */
export function TasteInjectionLine({ run }: { run: TasteInjectionRun }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  if (run.entries.length === 0) return null;
  const seconds = (run.latencyMs / 1000).toFixed(1);
  return (
    <div className="flex flex-col items-end gap-1 pt-1">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-muted-foreground text-xs hover:bg-accent hover:text-foreground"
      >
        <PaletteIcon className="size-3" />
        {gt`${plural(
          { count: run.entries.length },
          {
            one: "Brought in 1 taste memory",
            other: part`Brought in ${{ count: run.entries.length }} taste memories`,
          },
        )}`}
        <ChevronDownIcon className={cn("size-3 transition-transform", open && "rotate-180")} />
      </button>
      {open ? (
        <ul className="flex max-w-md flex-col gap-1 rounded-lg border bg-muted/40 px-3 py-2 text-xs">
          {run.entries.map((entry) => (
            <li key={entry.id} className={cn(entry.title === null && "text-muted-foreground")}>
              {entry.title ?? <T>Deleted memory</T>}
            </li>
          ))}
          <li className="text-muted-foreground tabular-nums">{gt`Picked in ${{ seconds }} s`}</li>
        </ul>
      ) : null}
    </div>
  );
}
