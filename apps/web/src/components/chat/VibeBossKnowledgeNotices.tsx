// VibeBoss: "knowledge updated" lines in a conversation, one per organizer batch that changed knowledge.
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { ChevronRightIcon, LibraryIcon } from "lucide-react";
import { use, useEffect, useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { useEnvironmentQuery } from "../../state/query";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { formatShortTimestamp } from "../../timestampFormat";
import {
  type KnowledgeUpdate,
  KnowledgeUpdateSheet,
  useRefreshOnKnowledgeRecords,
} from "../vibeboss/knowledge/KnowledgeUpdates";
import { type TimelineRow, TimelineRowCtx } from "./timelineRowContext";

const NOTICE_LIMIT = 50;
const EMPTY: ReadonlyArray<KnowledgeUpdate> = [];

/** This conversation's batches that changed knowledge, while it loads the knowledge base. */
export function useKnowledgeNotices(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | null;
  readonly working: boolean;
}): ReadonlyArray<KnowledgeUpdate> {
  const { environmentId, threadId, working } = input;
  const overview = useEnvironmentQuery(
    threadId === null
      ? null
      : vibeBossEnvironment.knowledgeOverview({ environmentId, input: { threadId } }),
  );
  const enabled = overview.data?.enabled === true;
  const updates = useEnvironmentQuery(
    threadId === null || !enabled
      ? null
      : vibeBossEnvironment.knowledgeUpdates({
          environmentId,
          input: { threadId, limit: NOTICE_LIMIT },
        }),
  );
  const refreshOverview = overview.refresh;
  const refreshUpdates = updates.refresh;
  useRefreshOnKnowledgeRecords(refreshOverview);
  useRefreshOnKnowledgeRecords(refreshUpdates);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a settled turn may have turned knowledge on or been organized
  useEffect(() => {
    if (working) return;
    refreshOverview();
    refreshUpdates();
  }, [working, refreshOverview, refreshUpdates]);
  if (!enabled) return EMPTY;
  return (updates.data?.updates ?? EMPTY).filter((update) => update.notice !== null);
}

/**
 * Each batch goes after the last message written before it was organized, so a line reads in
 * the order things happened however many messages follow.
 */
export function placeKnowledgeNotices(
  rows: ReadonlyArray<TimelineRow>,
  notices: ReadonlyArray<KnowledgeUpdate>,
): ReadonlyMap<string, ReadonlyArray<KnowledgeUpdate>> {
  const placed = new Map<string, KnowledgeUpdate[]>();
  if (notices.length === 0) return placed;
  const messages = rows.flatMap((row) =>
    row.kind === "message" ? [{ id: row.id, at: Date.parse(row.message.createdAt) }] : [],
  );
  if (messages.length === 0) return placed;
  for (const notice of notices.toSorted((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    const at = Date.parse(notice.createdAt);
    const anchor = messages.findLast((message) => message.at <= at) ?? messages[0]!;
    placed.set(anchor.id, [...(placed.get(anchor.id) ?? []), notice]);
  }
  return placed;
}

function KnowledgeNoticeLine(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly update: KnowledgeUpdate;
}) {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-muted-foreground text-xs hover:bg-accent hover:text-foreground"
      >
        <LibraryIcon className="size-3" />
        <span>{props.update.notice}</span>
        <span className="tabular-nums">
          {formatShortTimestamp(props.update.createdAt, timestampFormat)}
        </span>
        <ChevronRightIcon className="size-3" />
      </button>
      <KnowledgeUpdateSheet
        environmentId={props.environmentId}
        target={open ? { updateId: props.update.id, threadId: props.threadId } : null}
        onClose={() => setOpen(false)}
      />
    </>
  );
}

/** The lines placed after one timeline message, if any. */
export function KnowledgeNoticeSlot(props: { readonly rowId: string }) {
  const ctx = use(TimelineRowCtx);
  const notices = ctx.knowledgeNotices?.get(props.rowId);
  const threadId = ctx.threadRef?.threadId;
  if (!notices || notices.length === 0 || threadId === undefined) return null;
  return (
    <div className="flex flex-col items-start gap-1 px-1 pt-1">
      {notices.map((update) => (
        <KnowledgeNoticeLine
          key={update.id}
          environmentId={ctx.activeThreadEnvironmentId}
          threadId={threadId}
          update={update}
        />
      ))}
    </div>
  );
}
