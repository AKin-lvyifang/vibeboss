import {
  VIBEBOSS_DEMO_SLOTS,
  isDemoReady,
  type DemoLayout,
  type DemoSlot,
  type DemoStatus,
  type SlotStatus,
  type VibeBossDemoVersion,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { Bot, XIcon } from "lucide-react";
import { type DragEvent, type ReactNode, useEffect, useRef, useState } from "react";

import { GlyphBackground } from "~/components/animate-ui/backgrounds/glyph";
import { AntigravityIcon, ClaudeAI, OpenAI } from "~/components/Icons";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Progress, ProgressTrack, ProgressValue } from "~/components/ui/progress";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Toggle } from "~/components/ui/toggle";
import { useClientSettings } from "~/hooks/useSettings";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { useSurfaceVisible } from "~/lib/vibebossSurfaceVisibility";
import { formatShortTimestamp } from "~/timestampFormat";

/**
 * What the Demo panel draws, apart from where its pages and layout come from: the live panel
 * reads a thread's demos, the sample project passes bundled ones.
 */

/** Each progress report rolls the number and bar up over this, so a jump from 0 to 70 reads as counting. */
const PROGRESS_ROLL = { type: "tween", duration: 1.4, ease: "easeOut" } as const;

/** Demos are laid out for a desktop browser; thumbnails scale this width down. */
const DEMO_PAGE_WIDTH = 1280;

type DemoAuthor = Pick<DemoStatus, "agent" | "agentKind">;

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

export function useDemoAgentName() {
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

export function DemoThumbnail({ url }: { readonly url: string }) {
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

export interface DemoDropTargetProps {
  readonly onDragOver: (event: DragEvent<HTMLElement>) => void;
  readonly onDragLeave: (event: DragEvent<HTMLElement>) => void;
  readonly onDrop: (event: DragEvent<HTMLElement>) => void;
}

export function DemoSlotCard(props: {
  readonly slot: DemoSlot;
  readonly entry: SlotStatus | undefined;
  /** The page's thumbnail, drawn once the slot's demo is ready. */
  readonly thumbnail: ReactNode;
  readonly compact: boolean;
  readonly over: boolean;
  readonly dragging: boolean;
  readonly arrangeable: boolean;
  readonly drop: DemoDropTargetProps | undefined;
  readonly onDragStart: (event: DragEvent<HTMLElement>, entry: SlotStatus) => void;
  readonly onDragEnd: () => void;
  readonly onOpen: (entry: SlotStatus) => void;
  readonly onClear: (slot: DemoSlot) => void;
}) {
  const gt = useGT();
  const agentName = useDemoAgentName();
  const { slot, entry, compact } = props;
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
          {ready ? props.thumbnail : <DemoLoading status={entry.status} />}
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
        <span className="absolute top-1.5 right-1.5 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100">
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
  readonly visible: boolean;
  readonly renderThumbnail: (version: VibeBossDemoVersion, shown: boolean) => ReactNode;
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
  const { version } = props;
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
          {props.renderThumbnail(version, shown)}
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
            props.arrangeable &&
              "group-focus-within:hidden group-hover:hidden pointer-coarse:hidden",
          )}
        >
          {gt`Slot ${{ slot: props.slot }}`}
        </Badge>
      )}
      {props.arrangeable ? (
        <span className="hidden shrink-0 gap-0.5 group-focus-within:flex group-hover:flex pointer-coarse:flex">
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

export function DemoLibraryList(props: {
  readonly versions: ReadonlyArray<VibeBossDemoVersion> | null;
  readonly layout: DemoLayout;
  readonly freshCount: number;
  readonly visible: boolean;
  readonly renderThumbnail: (version: VibeBossDemoVersion, shown: boolean) => ReactNode;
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
                  visible={props.visible}
                  renderThumbnail={props.renderThumbnail}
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
