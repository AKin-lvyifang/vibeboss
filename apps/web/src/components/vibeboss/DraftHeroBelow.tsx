import { useAtomValue } from "@effect/atom-react";
import {
  scopedProjectKey,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { threadWokeAt } from "@t3tools/client-runtime/state/thread-settled";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { HistoryIcon } from "lucide-react";
import { memo, useId, useRef, useState, type KeyboardEvent } from "react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { useSidebarProjectGroups } from "~/hooks/useSidebarProjectGroups";
import { useSoftwareKeyboardOpen } from "~/hooks/useSoftwareKeyboardOpen";
import { cn } from "~/lib/utils";
import { environmentThreadShells } from "~/state/threads";
import { textDirection } from "~/textDirection";
import { buildThreadRouteParams } from "~/threadRoutes";
import { useUiStateStore } from "~/uiStateStore";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { ComposerBannerStack, type ComposerBannerStackItem } from "../chat/ComposerBannerStack";
import {
  RelativeTimeLabel,
  resolveSidebarThreadStatus,
  ThreadTopStatusLabel,
} from "../sidebar/SidebarThreadRow";
import { classifySplitThread, splitThreadKey } from "../sidebar/vibebossSplitThreads.logic";
import { ScrollArea } from "../ui/scroll-area";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import styles from "./DraftHeroBelow.module.css";
import { draftRecentThreads } from "./draftRecentThreads.logic";

export function DraftHeroBelow({
  projectKey,
  bannerItems,
}: {
  projectKey: string | null;
  bannerItems: readonly ComposerBannerStackItem[];
}) {
  const keyboardOpen = useSoftwareKeyboardOpen();
  if (!projectKey && !bannerItems.length) return null;
  return (
    <div
      className={cn("chat-composer-lane min-h-0 flex-1", styles.below)}
      data-keyboard-open={(keyboardOpen && bannerItems.length > 0) || undefined}
    >
      <ScrollArea
        key={projectKey}
        className="pointer-events-auto mx-auto max-w-(--chat-content-max-width)"
        scrollFade
        hideScrollbars
        observeContent
        focusRing={false}
      >
        <div className={cn("@container flex flex-col", styles.content)}>
          {bannerItems.length > 0 ? (
            <div className="flex flex-col gap-1 pt-4">
              <ComposerBannerStack items={bannerItems} detached />
            </div>
          ) : null}
          {!keyboardOpen && projectKey && <RecentProjectThreads projectKey={projectKey} />}
        </div>
      </ScrollArea>
    </div>
  );
}

// Only the project and shell subscriptions affect the list, never the current draft text.
const RecentProjectThreads = memo(function RecentProjectThreads({
  projectKey,
}: {
  projectKey: string;
}) {
  const headingId = useId();
  const excluded = useUiStateStore((state) => state.sidebarExcludedEnvironmentIds);
  const groups = useSidebarProjectGroups(new Set(excluded));
  const group = groups.find((entry) =>
    entry.memberProjectRefs.some((ref) => scopedProjectKey(ref) === projectKey),
  );
  const shells = useAtomValue(environmentThreadShells.visibleThreadShellsAtom);
  if (!group) return null;
  const threads = draftRecentThreads(shells, group.memberProjectRefs);
  if (threads.length === 0) return null;
  return (
    <section aria-labelledby={headingId} className="mt-3 first:mt-4.5 @max-[40rem]:first:mt-3">
      <h2
        id={headingId}
        className={cn(
          "mb-0.75 flex h-8 items-center gap-1.75 px-3.75 font-medium @max-[40rem]:px-2.25",
          styles.heading,
        )}
      >
        <HistoryIcon aria-hidden className="size-3.75" />
        <T>Recent threads</T>
      </h2>
      {threads.map((thread) => (
        <RecentThreadRow key={splitThreadKey(thread)} thread={thread} />
      ))}
    </section>
  );
});

function moveFocus(event: KeyboardEvent<HTMLButtonElement>) {
  const row = event.currentTarget;
  const group = row.parentElement;
  if (!group) return;
  const rows = Array.from(group.querySelectorAll("button"));
  const index = rows.indexOf(row);
  const target = new Map([
    ["Home", rows[0]],
    ["End", rows.at(-1)],
    ["ArrowDown", rows[index + 1] ?? rows[0]],
    ["ArrowUp", rows.at(index - 1)],
  ]).get(event.key);
  if (!target) return;
  event.preventDefault();
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: "nearest" });
}

function RecentThreadRow({ thread }: { thread: EnvironmentThreadShell }) {
  const gt = useGT();
  const navigate = useNavigate();
  const ref = scopeThreadRef(thread.environmentId, thread.id);
  const visited = useUiStateStore((state) => state.threadLastVisitedAtById[scopedThreadKey(ref)]);
  const lastVisitedAt = resolveThreadLastVisitedAt(thread.lastVisitedAt, visited);
  const minute = useNowMinute();
  const { status, topStatus, isUnread, isWoke } = resolveSidebarThreadStatus(
    thread,
    lastVisitedAt,
    threadWokeAt(thread, { now: `${minute}:00.000Z` }),
    gt,
  );
  const split = classifySplitThread({ ...thread, lastVisitedAt });
  const dot = split.category === "unread" && isWoke ? null : split.dotClass;
  const label = useRef<HTMLSpanElement>(null);
  const [clipped, setClipped] = useState(false);
  const measureTitle = () => {
    const el = label.current;
    setClipped(!!el && el.scrollWidth > el.clientWidth);
  };
  return (
    <SharedTooltipTrigger
      label={thread.title}
      disabled={!clipped}
      align="start"
      render={
        <button
          type="button"
          onMouseEnter={measureTitle}
          onFocus={measureTitle}
          onKeyDown={moveFocus}
          onClick={() =>
            void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) })
          }
          className="group/recent flex min-h-9 w-full items-center gap-3 rounded-md px-3.75 py-1.5 text-start text-sm hover:bg-foreground/4 focus-visible:bg-foreground/4 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-info-foreground active:bg-foreground/8 @max-[40rem]:min-h-11 @max-[40rem]:gap-2.5 @max-[40rem]:p-2.25"
        />
      }
    >
      <span
        ref={label}
        dir={textDirection(thread.title)}
        className={cn(
          "min-w-0 flex-1 truncate group-hover/recent:text-foreground group-focus-visible/recent:text-foreground @max-[40rem]:line-clamp-2 @max-[40rem]:whitespace-normal @max-[40rem]:leading-5.25 @max-[40rem]:wrap-anywhere",
          isUnread ? "font-medium text-foreground" : "text-foreground/75",
        )}
      >
        {thread.title}
      </span>
      <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-xs tabular-nums">
        {dot || !topStatus ? (
          <>
            {dot && (
              <span
                role="img"
                aria-label={
                  split.category === "attention"
                    ? gt({ context: "thread status: waits on the user" })`Needs you`
                    : gt({ context: "thread status: finished, not opened yet" })`Unread`
                }
                className={cn("size-1.5 rounded-full", dot)}
              />
            )}
            <RelativeTimeLabel timestamp={resolveThreadActivityTimestamp(thread)} />
          </>
        ) : (
          <ThreadTopStatusLabel topStatus={topStatus} status={status} thread={thread} />
        )}
      </span>
    </SharedTooltipTrigger>
  );
}
