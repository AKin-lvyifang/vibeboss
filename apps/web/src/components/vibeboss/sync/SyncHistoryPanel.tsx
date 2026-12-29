import type { SyncDiff, SyncHistory } from "@t3tools/contracts/vibebossSync";
import { useGT, useLocale } from "gt-react";
import { ChevronDownIcon, ChevronUpIcon, HistoryIcon } from "lucide-react";
import { useState } from "react";

import { useClientSettings } from "../../../hooks/useSettings";
import { useNowMinute } from "../../../hooks/useNowMinute";
import { cn } from "../../../lib/utils";
import { useEnvironmentQuery } from "../../../state/query";
import { vibeBossEnvironment } from "../../../state/vibeboss";
import { formatShortTimestamp } from "../../../timestampFormat";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/spinner";
import { toastManager } from "../../ui/toast";
import { diffLines } from "../memoryProposal.logic";
import { VibeBossAside } from "../VibeBossShared";
import { formatBytes } from "../../../lib/formatBytes";
import { SyncEmpty } from "./SyncParts";
import { deviceLabel } from "./syncState";
import { historyDetail, historyTitle } from "./syncText";
import { type LoadedSync, useHeld } from "./useSync";

type HistoryEntry = SyncHistory["entries"][number];
type Content = SyncDiff["current"]["content"];

const DAY = 86_400_000;

function useDayName() {
  const gt = useGT();
  const locale = useLocale();
  const now = Date.parse(`${useNowMinute()}:00Z`);
  return (iso: string) => {
    const at = new Date(iso);
    const key = at.toDateString();
    if (key === new Date(now).toDateString()) return gt`Today`;
    if (key === new Date(now - DAY).toDateString()) return gt`Yesterday`;
    return new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(at);
  };
}

function ReadError(props: { readonly error: string; readonly onRetry: () => void }) {
  const gt = useGT();
  return (
    <div className="flex flex-wrap items-center gap-2 py-3 text-destructive text-xs">
      <span className="min-w-0 wrap-anywhere">{props.error}</span>
      <Button size="xs" variant="outline" onClick={props.onRetry}>
        {gt`Retry`}
      </Button>
    </div>
  );
}

function Changes(props: {
  readonly current: Content;
  readonly saved: Content;
  readonly origin: string;
}) {
  const gt = useGT();
  const { current, saved } = props;
  const describe = (content: Content) =>
    content.kind === "deleted"
      ? gt`The file is deleted`
      : content.kind === "binary"
        ? gt`Not a text file, ${{ size: formatBytes(content.sizeBytes) }}`
        : gt`Text file`;
  const readable = (content: Content) => (content.kind === "text" ? content.text : "");
  const text =
    current.kind !== "binary" &&
    saved.kind !== "binary" &&
    (current.kind === "text" || saved.kind === "text");
  const lines = text ? diffLines(readable(current), readable(saved)) : [];
  const removed = lines.filter((line) => line.sign === "-").length;
  return (
    <>
      <div className="flex items-baseline justify-between gap-2">
        <h4 className="font-medium text-xs">{gt`What restoring changes`}</h4>
        {text ? (
          <span className="shrink-0 text-xs tabular-nums">
            <span className="text-success-foreground">+{lines.length - removed}</span>{" "}
            <span className="text-destructive">−{removed}</span>
          </span>
        ) : null}
      </div>
      <p className="mt-2 text-muted-foreground text-xs leading-relaxed">{props.origin}</p>
      {text ? (
        lines.length === 0 ? (
          <p className="mt-2 text-muted-foreground text-xs">{gt`Both versions are the same.`}</p>
        ) : (
          <div className="mt-2 max-h-80 overflow-y-auto rounded-md">
            {lines.map((line, index) => (
              <div
                // oxlint-disable-next-line react/no-array-index-key -- lines have no identity besides their place
                key={index}
                data-sign={line.sign}
                className={cn(
                  "flex gap-2 px-2.5 py-1.5 text-xs leading-relaxed",
                  line.sign === "-"
                    ? "bg-destructive/8 text-destructive"
                    : "bg-success/10 text-success-foreground",
                )}
              >
                <span aria-hidden>{line.sign === "-" ? "−" : "+"}</span>
                <span className="min-w-0 flex-1 whitespace-pre-wrap wrap-anywhere">
                  {line.segments.map((segment, at) =>
                    segment.changed ? (
                      <mark
                        // oxlint-disable-next-line react/no-array-index-key -- segments have no identity besides their place
                        key={at}
                        className="rounded-xs bg-current/15 text-current"
                      >
                        {segment.text}
                      </mark>
                    ) : (
                      segment.text
                    ),
                  )}
                </span>
              </div>
            ))}
          </div>
        )
      ) : (
        <div className="mt-2 grid gap-1 text-xs">
          <p className="text-destructive">− {describe(current)}</p>
          <p className="text-success-foreground">+ {describe(saved)}</p>
        </div>
      )}
    </>
  );
}

function EntryDiff(props: {
  readonly sync: LoadedSync;
  readonly recordId: string;
  readonly onRestored: () => void;
}) {
  const gt = useGT();
  const { sync, recordId } = props;
  const { state } = sync;
  const query = useEnvironmentQuery(
    vibeBossEnvironment.sync.diff({ environmentId: sync.environmentId, input: { recordId } }),
  );
  if (query.error !== null) return <ReadError error={query.error} onRetry={query.refresh} />;
  const diff = query.data;
  if (diff === null) {
    return (
      <div className="flex justify-center py-5">
        <Spinner size="sm" />
      </div>
    );
  }
  const restore = async () => {
    if (!(await sync.restore(recordId, diff.currentVersion))) {
      query.refresh();
      return;
    }
    toastManager.add({ type: "success", title: gt`Restored to this version.` });
    props.onRestored();
  };
  return (
    <div className="pb-3">
      <Changes
        current={diff.current.content}
        saved={diff.saved.content}
        origin={gt`The current version is from ${{ current: deviceLabel(state, diff.current.source) }}, and the replaced one is from ${{ saved: deviceLabel(state, diff.saved.source) }}.`}
      />
      <p className="mt-2.5 text-muted-foreground text-xs leading-relaxed">
        {!state.enabled
          ? gt`Sync is off, so restoring only affects this device. The current version stays in the history.`
          : state.phase === "paused"
            ? gt`It is sent once sync continues. The current version stays in the history.`
            : gt`Restoring syncs to the chosen environments. The current version stays in the history.`}
      </p>
      <div className="mt-2.5 flex justify-end">
        <Button
          size="xs"
          variant="outline"
          disabled={sync.locked || query.isPending}
          onClick={() => void restore()}
        >
          {gt`Restore this version`}
        </Button>
      </div>
    </div>
  );
}

function Entry(props: { readonly sync: LoadedSync; readonly entry: HistoryEntry }) {
  const gt = useGT();
  const { sync, entry } = props;
  const [open, setOpen] = useState(false);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const title = historyTitle(gt, sync.state, sync.catalog, entry);
  const Chevron = open ? ChevronUpIcon : ChevronDownIcon;
  const summary = (
    <span className="min-w-0 flex-1 text-start">
      <span className="block wrap-anywhere font-medium text-sm">{title}</span>
      <span className="mt-0.5 flex gap-3 text-muted-foreground text-xs leading-relaxed">
        <span className="shrink-0 tabular-nums">
          {formatShortTimestamp(entry.at, timestampFormat)}
        </span>
        <span className="min-w-0 wrap-anywhere">
          {historyDetail(gt, sync.state, sync.catalog, entry)}
        </span>
      </span>
    </span>
  );
  if (!entry.restorable) {
    return <div className="flex border-border/50 border-b py-3">{summary}</div>;
  }
  return (
    <div className="border-border/50 border-b">
      <button
        type="button"
        className="flex w-full cursor-pointer items-start gap-2 rounded-md py-3 outline-none ring-ring/40 focus-visible:ring-2 focus-visible:ring-inset"
        aria-expanded={open}
        aria-label={gt`View the replaced version of ${{ name: title }}`}
        onClick={() => setOpen(!open)}
      >
        {summary}
        <Chevron aria-hidden className="mt-1 size-3.5 shrink-0 text-muted-foreground" />
      </button>
      {open ? (
        <EntryDiff sync={sync} recordId={entry.recordId} onRestored={() => setOpen(false)} />
      ) : null}
    </div>
  );
}

/** One page, and below it the next once it is asked for. */
function HistoryPage(props: {
  readonly sync: LoadedSync;
  readonly cursor: string | null;
  readonly afterDay: string | null;
}) {
  const gt = useGT();
  const dayName = useDayName();
  const { sync, cursor, afterDay } = props;
  const [more, setMore] = useState(false);
  const query = useEnvironmentQuery(
    vibeBossEnvironment.sync.history({
      environmentId: sync.environmentId,
      input: { version: sync.state.historyVersion, ...(cursor === null ? {} : { cursor }) },
    }),
  );
  const page = useHeld(query.data);
  if (page === null) {
    return query.error === null ? (
      <div className="flex justify-center py-6">
        <Spinner size="sm" />
      </div>
    ) : (
      <ReadError error={query.error} onRetry={query.refresh} />
    );
  }
  if (page.entries.length === 0 && cursor === null) {
    return (
      <SyncEmpty icon={HistoryIcon} title={gt`No sync history yet`}>
        {gt`After the first merge, changes and backups show here.`}
      </SyncEmpty>
    );
  }
  const days = page.entries.map((entry) => dayName(entry.at));
  return (
    <>
      {page.entries.map((entry, index) => (
        <div key={entry.recordId}>
          {days[index] === (index === 0 ? afterDay : days[index - 1]) ? null : (
            <h3
              className={cn(
                "pb-0.5 font-medium text-muted-foreground text-xs",
                index === 0 && cursor === null ? "pt-1" : "pt-5",
              )}
            >
              {days[index]}
            </h3>
          )}
          <Entry sync={sync} entry={entry} />
        </div>
      ))}
      {page.nextCursor === null ? null : more ? (
        <HistoryPage sync={sync} cursor={page.nextCursor} afterDay={days.at(-1) ?? afterDay} />
      ) : (
        <div className="flex justify-center pt-3">
          <Button size="sm" variant="ghost" onClick={() => setMore(true)}>
            {gt`Load earlier entries`}
          </Button>
        </div>
      )}
    </>
  );
}

export function HistoryPanel(props: { readonly sync: LoadedSync; readonly onClose: () => void }) {
  const gt = useGT();
  return (
    <VibeBossAside title={gt`Sync history`} onClose={props.onClose}>
      <div>
        <HistoryPage sync={props.sync} cursor={null} afterDay={null} />
      </div>
    </VibeBossAside>
  );
}
