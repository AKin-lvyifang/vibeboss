import { useAtomValue } from "@effect/atom-react";
import {
  demoPagePath,
  demoVersionPagePath,
  isDemoReady,
  VIBEBOSS_DEMO_SLOTS,
  type DemoLayout,
  type DemoSlot,
  type DemoStatus,
  type ScopedThreadRef,
  type SlotStatus,
  type VibeBossDemoSnapshot,
  type VibeBossDemoVersion,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { Bot, LayoutGrid, XIcon } from "lucide-react";
import { type DragEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";

import { useAssetUrlState } from "~/assets/assetUrls";
import { openFileInPreview } from "~/browser/openFileInPreview";
import { GlyphBackground } from "~/components/animate-ui/backgrounds/glyph";
import { AntigravityIcon, ClaudeAI, OpenAI } from "~/components/Icons";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";
import { Progress, ProgressTrack, ProgressValue } from "~/components/ui/progress";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { toastManager } from "~/components/ui/toast";
import { Toggle } from "~/components/ui/toggle";
import { useClientSettings } from "~/hooks/useSettings";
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
import { vibeBossEnvironment } from "~/state/vibeboss";
import { formatShortTimestamp } from "~/timestampFormat";
import { clearDemoSlot, demoLayoutOf, placeDemoVersion, sameDemoLayout } from "~/vibebossDemos";
import { useDemoLibrary } from "./VibeBossDemoLibrary";
import { type DemoTabTarget, demoTabFor, rememberDemoTab } from "./VibeBossDemoTabs";

/** Each progress report rolls the number and bar up over this, so a jump from 0 to 70 reads as counting. */
const PROGRESS_ROLL = { type: "tween", duration: 1.4, ease: "easeOut" } as const;

/** Demos are laid out for a desktop browser; thumbnails scale this width down. */
const DEMO_PAGE_WIDTH = 1280;

/** How long the undo offer stays after a slot change. */
const ARRANGE_TOAST_MS = 5000;

type DemoAuthor = Pick<DemoStatus, "agent" | "agentKind">;

/** A version or slot being dragged, held outside React so a drag never re-renders its source. */
interface DemoDrag {
  readonly versionId: string;
  readonly from: DemoSlot | null;
}

function DemoAgentIcon({ author }: { readonly author: DemoAuthor }) {
  const className = "size-3.5 shrink-0";
  switch (author.agentKind) {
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

function useDemoAgentName() {
  const gt = useGT();
  return (author: DemoAuthor) => {
    switch (author.agentKind) {
      case "claude":
        return "Claude";
      case "codex":
        return "Codex";
      case "antigravity":
        return "Antigravity";
      case "other":
        return author.agent || gt`Agent`;
    }
  };
}

const authorKey = (author: DemoAuthor) =>
  author.agentKind === "other" ? `other:${author.agent}` : author.agentKind;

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

/** A page's thumbnail, loaded only while `shown`. */
function DemoPageThumbnail(props: {
  readonly threadRef: ScopedThreadRef;
  readonly path: string | null;
  readonly revision: string;
  readonly shown: boolean;
}) {
  const { threadRef, path, shown } = props;
  const thumbnail = useAssetUrlState(
    threadRef.environmentId,
    shown && path !== null ? { _tag: "workspace-file", threadId: threadRef.threadId, path } : null,
    props.revision,
  );
  return shown && thumbnail._tag === "Success" ? (
    <DemoThumbnail key={thumbnail.url} url={thumbnail.url} />
  ) : null;
}

/** Where a slot's page lives: its version, or the slot folder on servers without versions. */
const slotTarget = (entry: SlotStatus): DemoTabTarget =>
  entry.versionId
    ? { kind: "version", versionId: entry.versionId }
    : { kind: "slot", slot: entry.slot };

const targetPath = (threadRef: ScopedThreadRef, workspaceRoot: string, target: DemoTabTarget) =>
  `${workspaceRoot}/${
    target.kind === "version"
      ? demoVersionPagePath(threadRef.threadId, target.versionId)
      : demoPagePath(threadRef.threadId, target.slot)
  }`;

interface DropTargetProps {
  readonly onDragOver: (event: DragEvent<HTMLElement>) => void;
  readonly onDragLeave: (event: DragEvent<HTMLElement>) => void;
  readonly onDrop: (event: DragEvent<HTMLElement>) => void;
}

function DemoSlotCard(props: {
  readonly slot: DemoSlot;
  readonly entry: SlotStatus | undefined;
  readonly threadRef: ScopedThreadRef;
  readonly workspaceRoot: string;
  readonly visible: boolean;
  readonly compact: boolean;
  readonly over: boolean;
  readonly dragging: boolean;
  readonly arrangeable: boolean;
  readonly drop: DropTargetProps | undefined;
  readonly onDragStart: (event: DragEvent<HTMLElement>, entry: SlotStatus) => void;
  readonly onDragEnd: () => void;
  readonly onOpen: (entry: SlotStatus) => void;
  readonly onClear: (slot: DemoSlot) => void;
}) {
  const gt = useGT();
  const agentName = useDemoAgentName();
  const { slot, entry, threadRef, workspaceRoot, compact } = props;
  if (entry === undefined) {
    return (
      <div
        {...props.drop}
        className={cn(
          "flex min-h-0 min-w-0 flex-1 items-center justify-center rounded-xl border border-dashed p-2 text-center text-muted-foreground text-xs",
          props.over && "border-primary bg-primary/6 text-primary",
        )}
      >
        {gt`Drag a version to slot ${{ slot }}`}
      </div>
    );
  }
  const ready = isDemoReady(entry.status);
  const target = slotTarget(entry);
  const draggable = props.arrangeable && Boolean(entry.versionId);
  return (
    <div
      {...props.drop}
      draggable={draggable}
      onDragStart={draggable ? (event) => props.onDragStart(event, entry) : undefined}
      onDragEnd={draggable ? props.onDragEnd : undefined}
      className={cn(
        "group relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border bg-card transition-[border-color,box-shadow,opacity] hover:border-input hover:shadow-md/5",
        props.over && "border-primary ring-3 ring-primary/20",
        props.dragging && "opacity-40",
      )}
    >
      <button
        type="button"
        aria-label={gt`Demo ${{ slot }}`}
        onClick={() => props.onOpen(entry)}
        className="flex min-h-0 flex-1 flex-col text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <div className="relative min-h-0 w-full flex-1 overflow-hidden bg-muted">
          {ready ? (
            <DemoPageThumbnail
              threadRef={threadRef}
              path={targetPath(threadRef, workspaceRoot, target)}
              revision={entry.versionId ?? entry.status.version}
              shown={props.visible}
            />
          ) : (
            <DemoLoading status={entry.status} />
          )}
        </div>
        <div
          className={cn(
            "flex w-full shrink-0 items-center border-t font-medium",
            compact ? "h-7.5 gap-1.5 px-2 text-xs" : "h-9 gap-2 px-3 text-sm",
          )}
        >
          <span className="flex size-5 shrink-0 items-center justify-center rounded-md bg-accent text-xs tabular-nums">
            {slot}
          </span>
          <DemoAgentIcon author={entry.status} />
          {compact ? null : (
            <span className="min-w-0 max-w-1/2 shrink-0 truncate">{agentName(entry.status)}</span>
          )}
          {!compact && ready && entry.status.title !== null ? (
            <SharedTooltipTrigger
              render={<span className="min-w-0 truncate font-normal text-muted-foreground" />}
              label={entry.status.title}
            >
              · {entry.status.title}
            </SharedTooltipTrigger>
          ) : null}
          {entry.seq === undefined ? null : (
            <span className="ml-auto shrink-0 font-normal text-2xs text-muted-foreground tabular-nums">
              {`v${entry.seq}`}
            </span>
          )}
        </div>
      </button>
      {draggable ? (
        <span className="absolute top-1.5 right-1.5 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
          <Button
            type="button"
            variant="outline"
            size="icon-xs"
            aria-label={gt`Clear slot ${{ slot }}`}
            onClick={() => props.onClear(slot)}
          >
            <XIcon />
          </Button>
        </span>
      ) : null}
    </div>
  );
}

function DemoVersionRow(props: {
  readonly version: VibeBossDemoVersion;
  readonly slot: DemoSlot | null;
  readonly fresh: boolean;
  readonly threadRef: ScopedThreadRef;
  readonly workspaceRoot: string;
  readonly visible: boolean;
  readonly arrangeable: boolean;
  readonly dragging: boolean;
  readonly onDragStart: (event: DragEvent<HTMLElement>, version: VibeBossDemoVersion) => void;
  readonly onDragEnd: () => void;
  readonly onOpen: (version: VibeBossDemoVersion) => void;
  readonly onPlace: (version: VibeBossDemoVersion, slot: DemoSlot) => void;
}) {
  const gt = useGT();
  const agentName = useDemoAgentName();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const { version, threadRef, workspaceRoot } = props;
  const rowRef = useRef<HTMLDivElement>(null);
  const shown = useSurfaceVisible(rowRef) && props.visible;
  const title = version.title ?? gt`Untitled demo`;
  return (
    <div
      ref={rowRef}
      draggable={props.arrangeable}
      onDragStart={props.arrangeable ? (event) => props.onDragStart(event, version) : undefined}
      onDragEnd={props.arrangeable ? props.onDragEnd : undefined}
      className={cn(
        "group relative flex items-center gap-2.5 rounded-lg p-1.5 hover:bg-accent",
        props.arrangeable && "cursor-grab active:cursor-grabbing",
        props.fresh && "bg-primary/8",
        props.dragging && "opacity-40",
      )}
    >
      <button
        type="button"
        onClick={() => props.onOpen(version)}
        className="flex min-w-0 flex-1 items-center gap-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <span className="relative h-11.5 w-18 shrink-0 overflow-hidden rounded-md border bg-muted">
          <DemoPageThumbnail
            threadRef={threadRef}
            path={targetPath(threadRef, workspaceRoot, { kind: "version", versionId: version.id })}
            revision={version.id}
            shown={shown}
          />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5 font-medium text-sm">
            <DemoAgentIcon author={version} />
            <span className="truncate">{title}</span>
          </span>
          <span className="block truncate text-muted-foreground text-xs">
            {`${agentName(version)} · v${version.seq} · ${formatShortTimestamp(version.submittedAt, timestampFormat)}`}
          </span>
        </span>
      </button>
      {props.slot === null ? null : (
        <Badge
          variant="info"
          className={cn(
            "shrink-0",
            props.arrangeable && "group-focus-within:hidden group-hover:hidden",
          )}
        >
          {gt`Slot ${{ slot: props.slot }}`}
        </Badge>
      )}
      {props.arrangeable ? (
        <span className="hidden shrink-0 gap-0.5 group-focus-within:flex group-hover:flex">
          {VIBEBOSS_DEMO_SLOTS.map((slot) => (
            <Button
              key={slot}
              type="button"
              variant="outline"
              size="icon-xs"
              disabled={props.slot === slot}
              aria-label={gt`Show in slot ${{ slot }}`}
              onClick={() => props.onPlace(version, slot)}
            >
              <span className="tabular-nums">{slot}</span>
            </Button>
          ))}
        </span>
      ) : null}
    </div>
  );
}

const localDayKey = (date: Date) => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;

function useDemoDayLabel() {
  const gt = useGT();
  return (submittedAt: string) => {
    const date = new Date(submittedAt);
    const now = new Date();
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    if (localDayKey(date) === localDayKey(now)) return gt`Today`;
    if (localDayKey(date) === localDayKey(yesterday)) return gt`Yesterday`;
    return date.toLocaleDateString(undefined, {
      month: "long",
      day: "numeric",
      ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
    });
  };
}

function DemoLibraryList(props: {
  readonly versions: ReadonlyArray<VibeBossDemoVersion> | null;
  readonly layout: DemoLayout;
  readonly freshCount: number;
  readonly threadRef: ScopedThreadRef;
  readonly workspaceRoot: string;
  readonly visible: boolean;
  readonly arrangeable: boolean;
  readonly draggingId: string | null;
  readonly onDragStart: (event: DragEvent<HTMLElement>, version: VibeBossDemoVersion) => void;
  readonly onDragEnd: () => void;
  readonly onOpen: (version: VibeBossDemoVersion) => void;
  readonly onPlace: (version: VibeBossDemoVersion, slot: DemoSlot) => void;
}) {
  const gt = useGT();
  const agentName = useDemoAgentName();
  const dayLabel = useDemoDayLabel();
  const [filter, setFilter] = useState<string | null>(null);
  const versions = props.versions ?? [];
  const authors = [...new Map(versions.map((version) => [authorKey(version), version])).values()];
  const activeFilter = authors.some((author) => authorKey(author) === filter) ? filter : null;
  const fresh = new Set(
    versions
      .slice(0, props.freshCount)
      .flatMap((version) => (props.layout.includes(version.id) ? [] : [version.id])),
  );
  const days: { readonly label: string; readonly versions: VibeBossDemoVersion[] }[] = [];
  for (const version of versions) {
    if (activeFilter !== null && authorKey(version) !== activeFilter) continue;
    const label = dayLabel(version.submittedAt);
    const day = days.at(-1);
    if (day?.label === label) day.versions.push(version);
    else days.push({ label, versions: [version] });
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col border-t">
      {authors.length > 1 ? (
        <div className="flex shrink-0 flex-wrap items-center gap-1 px-2.5 pt-2 pb-1">
          <Toggle
            variant="tab"
            size="tab"
            pressed={activeFilter === null}
            onPressedChange={() => setFilter(null)}
          >
            {gt({ context: "filter, every author" })`All`}
          </Toggle>
          {authors.map((author) => (
            <Toggle
              key={authorKey(author)}
              variant="tab"
              size="tab"
              pressed={activeFilter === authorKey(author)}
              onPressedChange={() => setFilter(authorKey(author))}
            >
              <DemoAgentIcon author={author} />
              {agentName(author)}
            </Toggle>
          ))}
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2.5">
        {days.map((day) => (
          <section key={day.label}>
            <h3 className="px-1.5 pt-2.5 pb-1 font-normal text-muted-foreground text-xs">
              {day.label}
            </h3>
            {day.versions.map((version) => {
              const index = props.layout.indexOf(version.id);
              return (
                <DemoVersionRow
                  key={version.id}
                  version={version}
                  slot={index === -1 ? null : ((index + 1) as DemoSlot)}
                  fresh={fresh.has(version.id)}
                  threadRef={props.threadRef}
                  workspaceRoot={props.workspaceRoot}
                  visible={props.visible}
                  arrangeable={props.arrangeable}
                  dragging={props.draggingId === version.id}
                  onDragStart={props.onDragStart}
                  onDragEnd={props.onDragEnd}
                  onOpen={props.onOpen}
                  onPlace={props.onPlace}
                />
              );
            })}
          </section>
        ))}
      </div>
    </div>
  );
}

interface PushedSnapshot {
  readonly key: string;
  readonly snapshot: VibeBossDemoSnapshot;
}

export function DemoPanel(props: {
  readonly threadRef: ScopedThreadRef;
  readonly workspaceRoot: string | undefined;
  readonly visible: boolean;
}) {
  const gt = useGT();
  const agentName = useDemoAgentName();
  const { threadRef, workspaceRoot } = props;
  const { environmentId, threadId } = threadRef;
  const surface = useRef<HTMLDivElement>(null);
  const visible = useSurfaceVisible(surface) && props.visible;
  const library = useDemoLibrary(threadRef, workspaceRoot, visible);
  const httpBaseUrl = useEnvironmentHttpBaseUrl(environmentId);
  const createAssetUrl = useAtomQueryRunner(assetEnvironment.createUrl, { refresh: true });
  const openPreview = useAtomCommand(previewEnvironment.open);
  const closePreview = useAtomCommand(previewEnvironment.close, { reportFailure: false });
  const arrange = useAtomCommand(vibeBossEnvironment.demoArrange);
  const canArrange = useAtomValue(vibeBossEnvironment.demoArrange.permissionAtom(environmentId));

  // An arrange reply can land before the subscription pushes the same layout.
  const key = JSON.stringify([environmentId, threadId, workspaceRoot]);
  const [pushed, setPushed] = useState<PushedSnapshot>();
  const live = library.snapshot;
  const snapshot =
    pushed?.key === key &&
    live !== null &&
    (pushed.snapshot.layoutRevision ?? -1) > (live.layoutRevision ?? -1)
      ? { ...live, slots: pushed.snapshot.slots, layoutRevision: pushed.snapshot.layoutRevision }
      : live;
  const statuses = snapshot?.slots ?? null;
  const layoutRevision = library.versionCount === null ? undefined : snapshot?.layoutRevision;
  const arrangeable = canArrange && layoutRevision !== undefined;
  const layout = demoLayoutOf(statuses ?? []);
  const versionById = new Map(library.versions?.map((version) => [version.id, version]));

  const drag = useRef<DemoDrag | null>(null);
  const [over, setOver] = useState<DemoSlot | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);

  const openTarget = async (target: DemoTabTarget, version: string) => {
    if (workspaceRoot === undefined || httpBaseUrl === null) return;
    const hostRef = rightPanelHostRef(threadRef);
    const previous = demoTabFor(threadRef, workspaceRoot, target);
    const sessions = readThreadPreviewState(hostRef).sessions;
    if (previous && sessions[previous.tabId]) {
      if (previous.version === version) {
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
      filePath: targetPath(threadRef, workspaceRoot, target),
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
      rememberDemoTab(threadRef, hostRef, workspaceRoot, target, {
        tabId: opened.tabId,
        version,
      });
    }
  };

  const openDemo = (entry: SlotStatus) => {
    if (!isDemoReady(entry.status)) return;
    void openTarget(slotTarget(entry), entry.versionId ?? entry.status.version);
  };

  const openVersion = (version: VibeBossDemoVersion) =>
    void openTarget({ kind: "version", versionId: version.id }, version.id);

  const showConflict = () =>
    toastManager.add({
      type: "warning",
      title: gt`The demo slots changed elsewhere. Showing the latest layout.`,
    });

  const commit = async (next: DemoLayout, message: string) => {
    if (layoutRevision === undefined || sameDemoLayout(layout, next)) return;
    const before = layout;
    const result = await arrange({
      environmentId,
      input: { threadId, expectedLayoutRevision: layoutRevision, slots: next },
    });
    if (result._tag !== "Success") return;
    const { snapshot: applied, status } = result.value;
    setPushed({ key, snapshot: applied });
    if (status === "conflict") {
      showConflict();
      return;
    }
    const toastId = toastManager.add({
      type: "success",
      title: message,
      timeout: ARRANGE_TOAST_MS,
      actionProps: {
        children: gt({ context: "verb, reverts a slot change" })`Undo`,
        onClick: () => {
          toastManager.close(toastId);
          void undo(before, applied.layoutRevision);
        },
      },
    });
  };

  const undo = async (before: DemoLayout, afterRevision: number | undefined) => {
    if (afterRevision === undefined) return;
    const result = await arrange({
      environmentId,
      input: { threadId, expectedLayoutRevision: afterRevision, slots: before },
    });
    if (result._tag !== "Success") return;
    setPushed({ key, snapshot: result.value.snapshot });
    if (result.value.status === "conflict") showConflict();
  };

  const versionLabel = (versionId: string) => {
    const version =
      versionById.get(versionId) ?? statuses?.find((entry) => entry.versionId === versionId);
    if (version === undefined) return null;
    const author = "status" in version ? version.status : version;
    return { name: agentName(author), seq: version.seq ?? 0 };
  };

  const place = (versionId: string, slot: DemoSlot) => {
    const from = layout.indexOf(versionId);
    const displaced = layout[slot - 1];
    const label = versionLabel(versionId);
    const message =
      from !== -1 && from !== slot - 1 && displaced
        ? gt`Swapped slots ${{ from: from + 1 }} and ${{ slot }}`
        : label === null
          ? gt`Moved to slot ${{ slot }}`
          : gt`Slot ${{ slot }} now shows ${{ name: label.name }} v${{ seq: label.seq }}`;
    void commit(placeDemoVersion(layout, versionId, slot), message);
  };

  const clear = (slot: DemoSlot) =>
    void commit(
      clearDemoSlot(layout, slot),
      gt`Cleared slot ${{ slot }}. The version stays in the library.`,
    );

  const startDrag = (event: DragEvent<HTMLElement>, versionId: string, from: DemoSlot | null) => {
    drag.current = { versionId, from };
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", versionId);
    // Fade the source after the browser has captured its drag image.
    setTimeout(() => setDraggingId(drag.current?.versionId ?? null), 0);
  };

  const endDrag = () => {
    drag.current = null;
    setDraggingId(null);
    setOver(null);
  };

  const dropTarget = (slot: DemoSlot): DropTargetProps | undefined =>
    arrangeable
      ? {
          onDragOver: (event) => {
            if (drag.current === null) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
            if (over !== slot) setOver(slot);
          },
          onDragLeave: (event) => {
            const next = event.relatedTarget;
            if (next instanceof Node && event.currentTarget.contains(next)) return;
            if (over === slot) setOver(null);
          },
          onDrop: (event) => {
            const dragged = drag.current;
            if (dragged === null) return;
            event.preventDefault();
            endDrag();
            if (dragged.from !== slot) place(dragged.versionId, slot);
          },
        }
      : undefined;

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.target instanceof HTMLElement && event.target.closest("[data-demo-library]")) return;
    const entry = statuses?.find((candidate) => String(candidate.slot) === event.key);
    if (!entry) return;
    event.preventDefault();
    openDemo(entry);
  };

  const showEmptySlots = arrangeable && (library.versionCount ?? 0) > 0;
  const libraryOpen = library.open && workspaceRoot !== undefined;
  const slotCards = (compact: boolean) =>
    workspaceRoot === undefined || statuses === null
      ? null
      : VIBEBOSS_DEMO_SLOTS.map((slot) => {
          const entry = statuses.find((candidate) => candidate.slot === slot);
          if (entry === undefined && !showEmptySlots) return null;
          return (
            <DemoSlotCard
              key={`${key}:${slot}`}
              slot={slot}
              entry={entry}
              threadRef={threadRef}
              workspaceRoot={workspaceRoot}
              visible={visible}
              compact={compact}
              over={over === slot}
              dragging={entry?.versionId != null && draggingId === entry.versionId}
              arrangeable={arrangeable}
              drop={dropTarget(slot)}
              onDragStart={(event, dragged) =>
                dragged.versionId && startDrag(event, dragged.versionId, dragged.slot)
              }
              onDragEnd={endDrag}
              onOpen={openDemo}
              onClear={clear}
            />
          );
        });

  return (
    <div ref={surface} className="flex h-full min-h-0 flex-col" onKeyDown={onKeyDown}>
      {workspaceRoot === undefined || statuses === null ? null : libraryOpen ? (
        <>
          <div className="flex h-37.5 shrink-0 gap-2 p-2 pb-1">{slotCards(true)}</div>
          <div data-demo-library="" className="flex min-h-0 flex-1 flex-col">
            <DemoLibraryList
              versions={library.versions}
              layout={layout}
              freshCount={Math.max(
                0,
                (snapshot?.libraryRevision ?? 0) - (library.seenWhenOpened ?? 0),
              )}
              threadRef={threadRef}
              workspaceRoot={workspaceRoot}
              visible={visible}
              arrangeable={arrangeable}
              draggingId={draggingId}
              onDragStart={(event, version) => startDrag(event, version.id, null)}
              onDragEnd={endDrag}
              onOpen={openVersion}
              onPlace={(version, slot) => place(version.id, slot)}
            />
          </div>
        </>
      ) : statuses.length === 0 && !showEmptySlots ? (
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
        <div className="flex h-full min-h-0 flex-col gap-2 p-2">{slotCards(false)}</div>
      )}
    </div>
  );
}
