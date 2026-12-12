import {
  demoPagePath,
  isDemoReady,
  type DemoStatus,
  type ScopedThreadRef,
  type SlotStatus,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { Bot, LayoutGrid } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";

import { useAssetUrlState } from "~/assets/assetUrls";
import { openFileInPreview } from "~/browser/openFileInPreview";
import { GlyphBackground } from "~/components/animate-ui/backgrounds/glyph";
import { AntigravityIcon, ClaudeAI, OpenAI } from "~/components/Icons";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";
import { Progress, ProgressTrack, ProgressValue } from "~/components/ui/progress";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { useSurfaceVisible } from "~/lib/vibebossSurfaceVisibility";
import { readThreadPreviewState } from "~/previewStateStore";
import { rightPanelHostRef, useRightPanelStore } from "~/rightPanelStore";
import { assetEnvironment } from "~/state/assets";
import { useEnvironmentHttpBaseUrl } from "~/state/environments";
import { previewEnvironment } from "~/state/preview";
import { useAtomCommand } from "~/state/use-atom-command";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";
import { useDemoStatuses } from "./VibeBossDemoStatuses";
import { demoTabForSlot, rememberDemoTab } from "./VibeBossDemoTabs";

/** Each progress report rolls the number and bar up over this, so a jump from 0 to 70 reads as counting. */
const PROGRESS_ROLL = { type: "tween", duration: 1.4, ease: "easeOut" } as const;

/** Demos are laid out for a desktop browser; thumbnails scale this width down. */
const DEMO_PAGE_WIDTH = 1280;

function DemoAgentIcon({ status }: { readonly status: DemoStatus }) {
  const className = "size-3.5 shrink-0";
  switch (status.agentKind) {
    case "claude":
      return <ClaudeAI className={className} />;
    case "codex":
      return <OpenAI className={className} />;
    case "antigravity":
      return <AntigravityIcon className={className} />;
    case "other":
      return <Bot className={className} />;
  }
}

function DemoAgentName({ status }: { readonly status: DemoStatus }) {
  const gt = useGT();
  switch (status.agentKind) {
    case "claude":
      return "Claude";
    case "codex":
      return "Codex";
    case "antigravity":
      return "Antigravity";
    case "other":
      return status.agent || gt`Agent`;
  }
}

function DemoLoading({ status }: { readonly status: DemoStatus }) {
  const gt = useGT();
  const glyphRef = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- each progress report sends one of the background's own click ripples out from the center.
  useEffect(() => {
    const element = glyphRef.current;
    if (!element || status.waiting || status.failed || status.progress === 0) return;
    const rect = element.getBoundingClientRect();
    element.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2,
      }),
    );
  }, [status.progress, status.waiting, status.failed]);
  return (
    <>
      <GlyphBackground
        ref={glyphRef}
        fps={20}
        burstMs={2400}
        className={cn(
          "absolute inset-0 text-foreground",
          (status.waiting || status.failed) && "opacity-50",
        )}
      />
      <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-4">
        {status.waiting || status.failed ? (
          <span className="rounded-lg bg-muted/85 px-3 py-1.5 text-muted-foreground text-sm">
            {status.failed ? gt`Not finished` : gt`Waiting`}
          </span>
        ) : (
          <div className="w-48 max-w-full rounded-xl bg-muted/85 px-4 py-3">
            <Progress value={status.progress}>
              <ProgressValue size="display" transition={PROGRESS_ROLL} />
              <ProgressTrack indicatorTransition={PROGRESS_ROLL} />
            </Progress>
          </div>
        )}
      </div>
    </>
  );
}

function DemoThumbnail({ url }: { readonly url: string }) {
  const frameRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ readonly width: number; readonly height: number } | null>(
    null,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the thumbnail scales a full-width page to whatever size the card has.
  useEffect(() => {
    const element = frameRef.current;
    if (!element) return;
    return observeResize(element, (entries) => {
      const rect = entries.at(-1)?.contentRect;
      if (rect) setSize({ width: rect.width, height: rect.height });
    });
  }, []);
  const scale = size === null ? 0 : size.width / DEMO_PAGE_WIDTH;
  return (
    <div ref={frameRef} className="absolute inset-0 overflow-hidden bg-background">
      {scale > 0 && size !== null ? (
        <iframe
          src={url}
          title=""
          tabIndex={-1}
          loading="lazy"
          // Demo pages run their own scripts, but never with the app's origin.
          sandbox="allow-scripts"
          className="pointer-events-none absolute top-0 left-0 origin-top-left border-0 bg-background"
          style={{
            width: DEMO_PAGE_WIDTH,
            height: size.height / scale,
            transform: `scale(${scale})`,
          }}
        />
      ) : null}
    </div>
  );
}

function DemoCard(props: {
  readonly entry: SlotStatus;
  readonly threadRef: ScopedThreadRef;
  readonly workspaceRoot: string;
  readonly visible: boolean;
  readonly onOpen: (entry: SlotStatus) => void;
}) {
  const gt = useGT();
  const { entry, threadRef, workspaceRoot, visible } = props;
  const ready = isDemoReady(entry.status);
  const thumbnail = useAssetUrlState(
    threadRef.environmentId,
    visible && ready
      ? {
          _tag: "workspace-file",
          threadId: threadRef.threadId,
          path: `${workspaceRoot}/${demoPagePath(threadRef.threadId, entry.slot)}`,
        }
      : null,
    entry.status.version,
  );

  return (
    <button
      type="button"
      aria-label={gt`Demo ${{ slot: entry.slot }}`}
      onClick={() => props.onOpen(entry)}
      className="group flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border bg-card text-left outline-none transition-[border-color,box-shadow] hover:border-input hover:shadow-md/5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      <div className="relative min-h-0 flex-1 overflow-hidden bg-muted">
        {ready ? (
          visible && thumbnail._tag === "Success" ? (
            <DemoThumbnail key={thumbnail.url} url={thumbnail.url} />
          ) : null
        ) : (
          <DemoLoading status={entry.status} />
        )}
      </div>
      <div className="flex h-9 shrink-0 items-center gap-2 border-t px-3 font-medium text-sm">
        <span className="flex size-5 items-center justify-center rounded-md bg-accent text-xs tabular-nums">
          {entry.slot}
        </span>
        <DemoAgentIcon status={entry.status} />
        <span className="min-w-0 max-w-1/2 shrink-0 truncate">
          <DemoAgentName status={entry.status} />
        </span>
        {ready && entry.status.title !== null ? (
          <SharedTooltipTrigger
            render={<span className="min-w-0 truncate font-normal text-muted-foreground" />}
            label={entry.status.title}
          >
            · {entry.status.title}
          </SharedTooltipTrigger>
        ) : null}
      </div>
    </button>
  );
}

export function DemoPanel(props: {
  readonly threadRef: ScopedThreadRef;
  readonly workspaceRoot: string | undefined;
  readonly visible: boolean;
}) {
  const gt = useGT();
  const { threadRef, workspaceRoot } = props;
  const surface = useRef<HTMLDivElement>(null);
  const visible = useSurfaceVisible(surface) && props.visible;
  const statuses = useDemoStatuses(threadRef, workspaceRoot, visible);
  const httpBaseUrl = useEnvironmentHttpBaseUrl(threadRef.environmentId);
  const createAssetUrl = useAtomQueryRunner(assetEnvironment.createUrl, { refresh: true });
  const openPreview = useAtomCommand(previewEnvironment.open);
  const closePreview = useAtomCommand(previewEnvironment.close, { reportFailure: false });

  const openDemo = async (entry: SlotStatus) => {
    if (workspaceRoot === undefined || httpBaseUrl === null || !isDemoReady(entry.status)) return;
    const hostRef = rightPanelHostRef(threadRef);
    const previous = demoTabForSlot(threadRef, entry.slot);
    const sessions = readThreadPreviewState(hostRef).sessions;
    if (previous && sessions[previous.tabId]) {
      if (previous.workspaceRoot === workspaceRoot && previous.version === entry.status.version) {
        useRightPanelStore.getState().openBrowser(hostRef, previous.tabId);
        return;
      }
      await closePreview({
        environmentId: hostRef.environmentId,
        input: { threadId: hostRef.threadId, tabId: previous.tabId },
      });
    }
    const opened = { tabId: null as string | null };
    const result = await openFileInPreview({
      threadRef,
      filePath: `${workspaceRoot}/${demoPagePath(threadRef.threadId, entry.slot)}`,
      workspaceRoot,
      httpBaseUrl,
      createAssetUrl,
      openPreview: async (input) => {
        const reply = await openPreview(input);
        if (reply._tag === "Success") opened.tabId = reply.value.tabId;
        return reply;
      },
    });
    if (result._tag === "Success" && opened.tabId !== null) {
      rememberDemoTab(threadRef, hostRef, entry.slot, {
        tabId: opened.tabId,
        version: entry.status.version,
        workspaceRoot,
      });
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const entry = statuses?.find((candidate) => String(candidate.slot) === event.key);
    if (!entry) return;
    event.preventDefault();
    void openDemo(entry);
  };

  return (
    <div ref={surface} className="flex h-full min-h-0 flex-col" onKeyDown={onKeyDown}>
      {workspaceRoot === undefined || statuses === null ? null : statuses.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <LayoutGrid />
            </EmptyMedia>
            <EmptyTitle>{gt`No demos yet`}</EmptyTitle>
            <EmptyDescription>{gt`Demos show here as agents hand them in.`}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="flex h-full min-h-0 flex-col gap-2 p-2">
          {statuses.map((entry) => (
            <DemoCard
              key={`${threadRef.environmentId}:${threadRef.threadId}:${workspaceRoot}:${entry.slot}`}
              entry={entry}
              threadRef={threadRef}
              workspaceRoot={workspaceRoot}
              visible={visible}
              onOpen={(demo) => void openDemo(demo)}
            />
          ))}
        </div>
      )}
    </div>
  );
}
