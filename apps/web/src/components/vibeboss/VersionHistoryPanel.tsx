import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { T, useGT, Var } from "gt-react";
import { CircleAlertIcon, RotateCcwIcon, UsersIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { isConfigConflict } from "../../vibebossConfigEdits";
import { collapseLines, pairLines, type HistoryLine } from "./historyLines";

export interface HistoryChangeSet {
  readonly added: ReadonlyArray<string>;
  readonly removed: ReadonlyArray<string>;
  readonly addedCount: number;
  readonly removedCount: number;
}

/** One version in the list: what that change did, and whether it can be brought back. */
export interface VersionHistoryItem extends HistoryChangeSet {
  readonly id: string;
  readonly title: ReactNode;
  readonly time: string;
  /** "From conversation: …", or what a run read. */
  readonly source?: ReactNode;
  readonly membersChanged?: boolean;
  /** Kept before full texts were saved: it can be read, not restored. */
  readonly readOnly: boolean;
  /** Restoring it would change nothing. */
  readonly sameAsCurrent: boolean;
}

/** What restoring would change compared with now. */
export interface RestorePreview extends HistoryChangeSet {
  readonly members?: HistoryChangeSet;
}

function LineText({ line }: { line: HistoryLine }) {
  if (line.mark === null || line.mark[0] >= line.mark[1]) return <>{line.text}</>;
  const [start, end] = line.mark;
  return (
    <>
      {line.text.slice(0, start)}
      <mark
        className={cn(
          "rounded-xs px-px text-inherit",
          line.kind === "add" ? "bg-success/30" : "bg-destructive/25",
        )}
      >
        {line.text.slice(start, end)}
      </mark>
      {line.text.slice(end)}
    </>
  );
}

function Lines(props: { readonly lines: ReadonlyArray<HistoryLine>; readonly warn?: boolean }) {
  return (
    <div className="flex flex-col gap-0.5">
      {props.lines.map((line, index) => (
        <div
          // Lines can repeat; the position keeps them apart.
          // oxlint-disable-next-line react/no-array-index-key -- a change list never reorders
          key={`${index}:${line.kind}`}
          className={cn(
            "whitespace-pre-wrap break-words rounded px-2 py-0.5 text-xs leading-5",
            line.kind === "add"
              ? props.warn
                ? "bg-warning/12"
                : "bg-success/12"
              : "bg-destructive/10 text-muted-foreground line-through",
          )}
        >
          <LineText line={line} />
        </div>
      ))}
    </div>
  );
}

/** The lines of a change; long ones fold to a few with a toggle. */
function ChangeLines(props: { readonly change: HistoryChangeSet; readonly collapsible: boolean }) {
  const [open, setOpen] = useState(false);
  const all = pairLines(props.change.added, props.change.removed);
  if (all.length === 0) return null;
  const short = collapseLines(all);
  const foldable = props.collapsible && short.length < all.length;
  const folded = foldable && !open;
  const hidden =
    props.change.addedCount -
    props.change.added.length +
    (props.change.removedCount - props.change.removed.length);
  return (
    <div className="flex flex-col gap-1">
      <Lines lines={folded ? short : all} />
      {foldable ? (
        <button
          type="button"
          className="self-start text-muted-foreground text-xs hover:text-foreground"
          onClick={() => setOpen(!open)}
        >
          {open ? (
            <T context="fold a long list of changed lines">Collapse</T>
          ) : (
            <T>
              Show all <Var>{all.length}</Var> lines
            </T>
          )}
        </button>
      ) : null}
      {!folded && hidden > 0 ? (
        <span className="text-muted-foreground text-xs">
          <T>
            <Var>{hidden}</Var> more lines not shown
          </T>
        </span>
      ) : null}
    </div>
  );
}

function Counts({ change }: { change: HistoryChangeSet }) {
  return (
    <span className="flex gap-1 font-medium text-xs tabular-nums">
      {change.addedCount > 0 ? <span className="text-success">+{change.addedCount}</span> : null}
      {change.removedCount > 0 ? (
        <span className="text-destructive">−{change.removedCount}</span>
      ) : null}
    </span>
  );
}

function ConfirmRestore(props: {
  readonly preview: RestorePreview | null;
  readonly busy: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}) {
  const { preview } = props;
  const members =
    preview?.members === undefined ? [] : pairLines(preview.members.added, preview.members.removed);
  const unchanged =
    preview !== null &&
    preview.addedCount === 0 &&
    preview.removedCount === 0 &&
    members.length === 0;
  return (
    <div className="mt-2.5 flex flex-col gap-2 rounded-lg border bg-card px-3 py-2.5">
      {preview === null ? (
        <span className="flex items-center gap-2 text-muted-foreground text-xs">
          <Spinner />
          <T>Comparing with now…</T>
        </span>
      ) : unchanged ? (
        <p className="font-medium text-sm">
          <T>Same as now</T>
        </p>
      ) : (
        <>
          <p className="font-medium text-sm">
            <T>After restoring, compared with now</T>
          </p>
          <ChangeLines change={preview} collapsible={false} />
          {members.length > 0 ? (
            <div className="flex flex-col gap-1">
              <span className="flex items-center gap-1.5 text-muted-foreground text-xs">
                <UsersIcon className="size-3.5" />
                <T>Members change too</T>
              </span>
              <Lines lines={members} warn />
            </div>
          ) : null}
        </>
      )}
      <div className="flex justify-end gap-1.5">
        <Button size="xs" variant="outline" onClick={props.onCancel}>
          <T>Cancel</T>
        </Button>
        <Button
          size="xs"
          disabled={preview === null || unchanged || props.busy}
          onClick={props.onConfirm}
        >
          <T context="confirm restoring an earlier version">Restore</T>
        </Button>
      </div>
    </div>
  );
}

/**
 * The version list beside lead rules and personal memory: each change with who made it, how many
 * lines came and went and which, and a way back to the text it left.
 */
export function VersionHistoryPanel(props: {
  readonly title: ReactNode;
  readonly onClose: () => void;
  readonly items: ReadonlyArray<VersionHistoryItem>;
  readonly loading: boolean;
  readonly error?: string | null;
  /** The editor has unsaved edits: restoring waits until they are saved or dropped. */
  readonly dirty: boolean;
  readonly onSave: () => void;
  readonly onDiscard: () => void;
  readonly canRestore: boolean;
  readonly confirming: string | null;
  readonly onConfirmingChange: (id: string | null) => void;
  readonly preview: RestorePreview | null;
  readonly restoring: boolean;
  readonly onRestore: (id: string) => void;
  /** A version just added by a restore: the list goes back to the top and it lights up briefly. */
  readonly fresh: string | null;
  readonly notice?: ReactNode;
  /** Below the last entry, such as a way to load earlier ones. */
  readonly more?: ReactNode;
}) {
  const gt = useGT();
  const scrollRef = useRef<HTMLDivElement>(null);
  const firstReadOnly = props.items.findIndex((item) => item.readOnly);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a restore adds a version on top; the list scrolls there so the user sees it
  useEffect(() => {
    if (props.fresh !== null) scrollRef.current?.scrollTo({ top: 0 });
  }, [props.fresh]);

  return (
    <>
      <div className="flex items-center gap-2 border-b py-2 pr-2 pl-4">
        <h2 className="min-w-0 flex-1 truncate font-medium text-sm">{props.title}</h2>
        <Button size="icon-sm" variant="ghost" aria-label={gt`Close`} onClick={props.onClose}>
          <XIcon />
        </Button>
      </div>
      {props.dirty ? (
        <div className="flex items-center gap-2 border-b bg-warning/10 py-2 pr-3 pl-4 text-xs">
          <CircleAlertIcon className="size-4 shrink-0 text-warning" />
          <span className="min-w-0 flex-1">
            <T>Unsaved edits. Save or discard them to restore.</T>
          </span>
          <Button size="xs" variant="outline" onClick={props.onDiscard}>
            <T>Discard edits</T>
          </Button>
          <Button size="xs" onClick={props.onSave}>
            <T>Save</T>
          </Button>
        </div>
      ) : null}
      {props.notice ? <div className="border-b px-4 py-3">{props.notice}</div> : null}
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
        {props.error ? <p className="px-4 py-3 text-destructive text-sm">{props.error}</p> : null}
        {props.loading && props.items.length === 0 ? (
          <div className="flex justify-center py-8">
            <Spinner />
          </div>
        ) : props.items.length === 0 ? (
          <p className="px-4 py-6 text-muted-foreground text-sm">
            <T>No changes yet</T>
          </p>
        ) : null}
        {props.items.map((item, index) => {
          const current = index === 0;
          const confirming = props.confirming === item.id;
          return (
            <div key={item.id}>
              {index === firstReadOnly ? (
                <div className="border-b bg-muted/60 px-4 py-2.5 text-muted-foreground text-xs">
                  <T>Earlier entries only kept which lines changed and can only be viewed.</T>
                </div>
              ) : null}
              <div
                className={cn(
                  "flex flex-col gap-2 border-b px-4 py-3.5 transition-colors duration-1000",
                  props.fresh === item.id
                    ? "bg-success/10"
                    : current
                      ? "bg-primary/4"
                      : "bg-transparent",
                )}
              >
                <div className="flex min-h-6 items-center gap-2">
                  <span className="min-w-0 truncate font-medium text-sm">{item.title}</span>
                  <Counts change={item} />
                  {current ? (
                    <span className="inline-flex h-[18px] shrink-0 items-center rounded bg-accent px-1.5 text-2xs text-muted-foreground">
                      <T context="the version in use now">Current</T>
                    </span>
                  ) : null}
                  <span className="flex-1" />
                  <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
                    {item.time}
                  </span>
                </div>
                {item.source ? (
                  <div className="-mt-1.5 flex min-w-0 items-center gap-1 text-muted-foreground text-xs">
                    {item.source}
                  </div>
                ) : null}
                {item.membersChanged ? (
                  <div className="-mt-1 flex items-center gap-1.5 text-muted-foreground text-xs">
                    <UsersIcon className="size-3.5" />
                    <T>Members changed</T>
                  </div>
                ) : null}
                <ChangeLines change={item} collapsible />
                {current || item.readOnly || confirming ? null : item.sameAsCurrent ? (
                  <span className="text-muted-foreground text-xs">
                    <T>Same as now</T>
                  </span>
                ) : (
                  <div>
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={props.dirty || !props.canRestore || props.restoring}
                      onClick={() => props.onConfirmingChange(item.id)}
                    >
                      <RotateCcwIcon />
                      <T>Restore this version</T>
                    </Button>
                  </div>
                )}
                {confirming ? (
                  <ConfirmRestore
                    preview={props.preview}
                    busy={props.restoring || props.dirty || !props.canRestore}
                    onCancel={() => props.onConfirmingChange(null)}
                    onConfirm={() => props.onRestore(item.id)}
                  />
                ) : null}
              </div>
            </div>
          );
        })}
        {props.more}
      </div>
    </>
  );
}

/** "From conversation: title", opening the conversation when it is still around. */
export function ConversationSource(props: {
  readonly title: string;
  readonly onOpen: (() => void) | null;
}) {
  return (
    <>
      <span className="shrink-0">
        <T>From conversation:</T>
      </span>
      {props.onOpen ? (
        <button
          type="button"
          className="min-w-0 truncate underline underline-offset-2 hover:text-foreground"
          onClick={props.onOpen}
        >
          {props.title}
        </button>
      ) : (
        <span className="min-w-0 truncate">{props.title}</span>
      )}
    </>
  );
}

/**
 * Tells the user why a restore did not happen, and whether it failed at all. The text may have
 * changed after the difference was shown, so callers read everything again on any failure.
 */
export function useRestoreFailureNotice() {
  const gt = useGT();
  return (result: AtomCommandResult<unknown, unknown>) => {
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return false;
    const failure = squashAtomCommandFailure(result);
    toastManager.add(
      isConfigConflict(failure)
        ? {
            type: "warning",
            title: gt`This changed elsewhere. The difference is updated; check it and restore again.`,
          }
        : {
            type: "error",
            title: gt`Not restored`,
            description: failure instanceof Error ? failure.message : undefined,
          },
    );
    return true;
  };
}
