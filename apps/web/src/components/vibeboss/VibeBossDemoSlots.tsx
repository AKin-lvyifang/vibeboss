import {
  type DemoDecision,
  demoStripEdges,
  demoStripReveal,
} from "@t3tools/client-runtime/vibeboss-demo-panel";
import { type DemoStatus, VIBEBOSS_DEMO_ALL_SLOTS } from "@t3tools/contracts/vibebossDemo";
import type { TaskCardSize } from "@t3tools/contracts/vibebossTaskCards";
import { useGT } from "gt-react";
import { Bot, CheckIcon, ChevronLeftIcon, ChevronRightIcon, PlusIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState, type DragEvent, type ReactNode } from "react";

import { GlyphBackground } from "~/components/animate-ui/backgrounds/glyph";
import { AntigravityIcon, ClaudeAI, OpenAI } from "~/components/Icons";
import { Button } from "~/components/ui/button";
import { Progress, ProgressTrack, ProgressValue } from "~/components/ui/progress";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import styles from "./DemoPanel.module.css";
import type { DemoPin } from "./useDemoPageLink";

/**
 * What the Demo panel draws, apart from where its pages and layout come from: the live panel
 * reads a thread's demos, the sample project passes bundled ones.
 */

/** Each progress report rolls the number and bar up over this, so a jump from 0 to 70 reads as counting. */
const PROGRESS_ROLL = { type: "tween", duration: 1.4, ease: "easeOut" } as const;

export type DemoAuthor = Pick<DemoStatus, "agent" | "agentKind">;

export function DemoAgentIcon({
  author,
  className: size = "size-3.5",
}: {
  readonly author: DemoAuthor;
  readonly className?: string;
}) {
  const className = cn("shrink-0", size);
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

export const demoAuthorKey = (author: DemoAuthor) =>
  author.agentKind === "other" ? `other:${author.agent}` : author.agentKind;

/** Work in progress; `compact` fits a slot, where the number alone tells how far it is. */
export function DemoLoading({
  status,
  compact = false,
}: {
  readonly status: DemoStatus;
  readonly compact?: boolean;
}) {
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
          <span
            className={cn(
              "rounded-lg bg-muted/85 text-muted-foreground",
              compact ? "px-2 py-1 text-xs" : "px-3 py-1.5 text-sm",
            )}
          >
            {status.failed ? gt`Not finished` : gt`Waiting`}
          </span>
        ) : compact ? (
          <span className="rounded-lg bg-muted/85 px-2 py-1 font-medium text-xs tabular-nums">
            {`${status.progress}%`}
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

/** Where a draft comes from: its task, or the thread that made it. */
export interface DemoSource {
  /** Drafts of one task or panel share it. */
  readonly key: string;
  readonly title: string;
  readonly icon: ReactNode;
  readonly size: TaskCardSize | null;
}

/** One draft on display, whatever thread or bundled page it comes from. */
export interface DemoDraft {
  /** The page it shows: a stored version, or a slot's own page on servers without versions. */
  readonly key: string;
  readonly author: DemoAuthor;
  readonly title: string | null;
  readonly draftNumber: number | null;
  /** The name the lead gave it when asking, such as "Version B". */
  readonly label: string | null;
  readonly seq: number | null;
  /** A newer version of this draft exists. */
  readonly old: boolean;
  /** Laid out for a phone. */
  readonly mobile: boolean;
  /** Set until the draft can be looked at. */
  readonly pending: DemoStatus | null;
  readonly source: DemoSource;
  readonly decision: DemoDecision;
  readonly pins: ReadonlyArray<DemoPin>;
  /** Whether it can be dragged to another slot. Work in progress stays where its page will land. */
  readonly movable: boolean;
  readonly removable: boolean;
  /** Whether its thread takes choices and notes. */
  readonly feedback: boolean;
}

export function useDemoDraftName() {
  const gt = useGT();
  const agentName = useDemoAgentName();
  return (draft: Pick<DemoDraft, "author" | "draftNumber" | "label">) =>
    draft.label ??
    (draft.draftNumber === null
      ? agentName(draft.author)
      : gt`Draft ${{ number: draft.draftNumber }}`);
}

/**
 * The screenshot taken when a draft was handed in, or who made it when there is none. The picture
 * on screen stays until the next one, such as the dark one, can be painted. Key it by draft.
 */
export function DemoThumbnail(props: {
  readonly url: string | null;
  readonly author: DemoAuthor;
  readonly title: string | null;
}) {
  const agentName = useDemoAgentName();
  const [shown, setShown] = useState<string | null>(null);
  const [broken, setBroken] = useState<string | null>(null);
  const next = props.url === shown || props.url === broken ? null : props.url;
  return (
    <>
      {shown === null && next === null ? (
        <span className="absolute inset-0 flex flex-col items-center justify-center gap-0.5 overflow-hidden px-1.5 text-center text-muted-foreground text-xs leading-4">
          <span className="max-w-full truncate">{agentName(props.author)}</span>
          {props.title === null ? null : <span className="max-w-full truncate">{props.title}</span>}
        </span>
      ) : null}
      {[shown, next].map((url) =>
        url === null ? null : (
          <img
            key={url}
            src={url}
            alt=""
            draggable={false}
            decoding="async"
            onLoad={() => setShown(url)}
            onError={() => {
              setBroken(url);
              if (url === shown) setShown(null);
            }}
            className={cn(
              "absolute inset-0 size-full object-cover object-top",
              url === next && "invisible",
            )}
          />
        ),
      )}
    </>
  );
}

export interface DemoDropTargetProps {
  readonly onDragOver: (event: DragEvent<HTMLElement>) => void;
  readonly onDragLeave: (event: DragEvent<HTMLElement>) => void;
  readonly onDrop: (event: DragEvent<HTMLElement>) => void;
}

const slotFrame =
  "group relative h-26.75 min-w-33 max-w-55 flex-1 overflow-hidden border transition-[border-color,opacity]";

function DemoSlotTile(props: {
  readonly index: number;
  readonly draft: DemoDraft | null;
  readonly thumbnail: ReactNode;
  readonly selected: boolean;
  readonly mixed: boolean;
  readonly over: boolean;
  readonly dragging: boolean;
  readonly removable: boolean;
  readonly drop: DemoDropTargetProps | undefined;
  readonly onSelect: () => void;
  readonly onRemove: () => void;
  readonly onDragStart: (event: DragEvent<HTMLElement>) => void;
  readonly onDragEnd: () => void;
}) {
  const gt = useGT();
  const draftName = useDemoDraftName();
  const { draft, selected } = props;
  const slot = props.index + 1;
  const adopted = draft?.decision.kind === "adopted";
  const draggable = draft?.movable === true;
  const name = draft === null ? null : draftName(draft);
  const version = draft?.seq == null ? "" : ` v${draft.seq}`;
  return (
    <div
      {...props.drop}
      data-demo-slot={slot}
      draggable={draggable}
      onDragStart={draggable ? props.onDragStart : undefined}
      onDragEnd={draggable ? props.onDragEnd : undefined}
      className={cn(
        slotFrame,
        styles.slot,
        draft === null
          ? "flex items-center justify-center border-dashed text-muted-foreground"
          : "bg-card",
        selected ? "border-primary" : "hover:border-foreground/24",
        props.over && "border-primary bg-primary/6",
        props.dragging && "opacity-40",
      )}
    >
      {draft === null ? (
        <span className="text-sm tabular-nums">{slot}</span>
      ) : (
        <>
          <span className="relative block h-19.5 overflow-hidden bg-background">
            {draft.pending === null ? (
              props.thumbnail
            ) : (
              <DemoLoading status={draft.pending} compact />
            )}
          </span>
          <span
            className={cn(
              "flex h-6.75 min-w-0 items-center gap-1.25 border-t px-2 text-xs leading-4.5",
              selected && "font-medium",
            )}
          >
            {props.mixed ? (
              <span className="flex size-3.25 shrink-0 items-center *:size-3.25">
                {draft.source.icon}
              </span>
            ) : null}
            <span className="font-medium text-muted-foreground tabular-nums">{slot}</span>
            <DemoAgentIcon author={draft.author} className="size-3.25" />
            <span className="min-w-0 truncate">{name}</span>
            {draft.seq === null ? null : (
              <span className="ml-auto shrink-0 font-normal text-2xs text-muted-foreground tabular-nums">
                {`v${draft.seq}`}
              </span>
            )}
          </span>
        </>
      )}
      <button
        type="button"
        aria-pressed={selected}
        aria-label={
          draft === null
            ? gt`Slot ${{ slot }}, empty, choose a version for it`
            : gt`Slot ${{ slot }}, ${{ title: draft.source.title }}, ${{ name: `${name}${version}` }}`
        }
        onClick={props.onSelect}
        className={cn(
          "absolute inset-0 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
          styles.slotButton,
          selected && "ring-1 ring-primary ring-inset",
        )}
      />
      {adopted ? (
        <span
          role="img"
          aria-label={gt`Adopted`}
          className="pointer-events-none absolute top-1.5 left-1.5 flex size-4.5 items-center justify-center rounded-full bg-success text-white ring-2 ring-card"
        >
          <CheckIcon strokeWidth={3} className="size-2.75" />
        </span>
      ) : null}
      {props.removable ? (
        <span className="absolute top-1 right-1 rounded-lg bg-background opacity-0 transition-opacity group-has-focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100">
          <Button
            type="button"
            variant="ghost-muted"
            size="icon-xs"
            aria-label={
              draft === null
                ? gt`Remove empty slot ${{ slot }}`
                : gt`Take the draft out of slot ${{ slot }}`
            }
            onClick={props.onRemove}
          >
            <XIcon />
          </Button>
        </span>
      ) : null}
    </div>
  );
}

/** A version or slot being dragged. `key` names the draft; `from` is its slot, if it has one. */
export interface DemoDrag {
  readonly key: string;
  readonly from: number | null;
}

/** Keeps the previous answer while it still holds, so scrolling rarely renders. */
const edgesOf = (element: HTMLElement) => {
  const next = demoStripEdges(element);
  return (edges: typeof next) =>
    edges.left === next.left && edges.right === next.right ? edges : next;
};

/** All slots in one row. They share the width while they fit, and scroll sideways once they do not. */
export function DemoSlotStrip(props: {
  readonly drafts: ReadonlyArray<DemoDraft | null>;
  readonly selected: number;
  readonly minimum: number;
  readonly maximum: number;
  readonly arrangeable: boolean;
  readonly canAdd: boolean;
  readonly renderThumbnail: (draft: DemoDraft) => ReactNode;
  readonly draggingKey: string | null;
  readonly over: number | null;
  readonly dropTarget: (index: number) => DemoDropTargetProps | undefined;
  readonly onDragStart: (event: DragEvent<HTMLElement>, drag: DemoDrag) => void;
  readonly onDragEnd: () => void;
  readonly onSelect: (index: number) => void;
  readonly onRemove: (index: number) => void;
  readonly onAdd: () => void;
}) {
  const gt = useGT();
  const row = useRef<HTMLDivElement>(null);
  const revealed = useRef(false);
  const [edges, setEdges] = useState({ left: false, right: false });
  const { drafts, selected } = props;
  const count = drafts.length;
  const mixed = new Set(drafts.flatMap((draft) => (draft ? [draft.source.key] : []))).size > 1;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- whether the row overflows is only known once it is laid out at its current width.
  useEffect(() => {
    const element = row.current;
    if (element === null || count === 0) return;
    return observeResize(element, () => setEdges(edgesOf(element)));
  }, [count]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the slot chosen by a key, a new slot or a restored panel can be out of view.
  useEffect(() => {
    const element = row.current;
    const slot = selected < count ? element?.children[selected] : undefined;
    if (!element || !(slot instanceof HTMLElement)) return;
    const left = demoStripReveal(element, {
      left: slot.offsetLeft - element.offsetLeft,
      width: slot.offsetWidth,
    });
    const behavior = revealed.current ? "smooth" : "instant";
    revealed.current = true;
    if (left !== null) element.scrollTo({ left, behavior });
  }, [selected, count]);

  const scroll = (direction: -1 | 1) =>
    row.current?.scrollBy({ left: direction * row.current.clientWidth * 0.8, behavior: "smooth" });
  const arrow = (direction: -1 | 1, shown: boolean) => (
    <span
      className={cn(
        "absolute top-1/2 z-1 -translate-y-1/2 rounded-full bg-card transition-opacity",
        styles.arrow,
        direction === -1 ? "left-1.5" : "right-1.5",
        !shown && "pointer-events-none opacity-0",
      )}
    >
      <Button
        type="button"
        variant="outline"
        size="icon-sm-pill"
        tabIndex={shown ? 0 : -1}
        aria-hidden={!shown}
        aria-label={direction === -1 ? gt`Show earlier slots` : gt`Show later slots`}
        onClick={() => scroll(direction)}
      >
        {direction === -1 ? (
          <ChevronLeftIcon className="size-3.75 text-foreground" />
        ) : (
          <ChevronRightIcon className="size-3.75 text-foreground" />
        )}
      </Button>
    </span>
  );
  return (
    <div className="relative shrink-0 border-b">
      <div
        ref={row}
        data-more={edges.left ? (edges.right ? "both" : "left") : edges.right ? "right" : undefined}
        onScroll={(event) => setEdges(edgesOf(event.currentTarget))}
        className={cn(
          "scrollbar-none relative flex gap-2 overflow-x-auto overscroll-x-contain px-3 py-2.5",
          styles.strip,
        )}
      >
        {drafts.map((draft, index) => (
          <DemoSlotTile
            // Slots are places: their number is what they are, whatever they show.
            key={VIBEBOSS_DEMO_ALL_SLOTS[index]}
            index={index}
            draft={draft}
            thumbnail={draft === null ? null : props.renderThumbnail(draft)}
            selected={index === selected}
            mixed={mixed}
            over={props.over === index}
            dragging={draft !== null && props.draggingKey === draft.key}
            removable={
              props.arrangeable && (draft === null ? count > props.minimum : draft.removable)
            }
            drop={props.dropTarget(index)}
            onSelect={() => props.onSelect(index)}
            onRemove={() => props.onRemove(index)}
            onDragStart={(event) =>
              draft && props.onDragStart(event, { key: draft.key, from: index })
            }
            onDragEnd={props.onDragEnd}
          />
        ))}
        {props.canAdd && count < props.maximum ? (
          <button
            type="button"
            aria-label={gt`Add a slot, up to ${{ maximum: props.maximum }}`}
            onClick={props.onAdd}
            className={cn(
              "flex w-8.5 shrink-0 items-center justify-center border border-input border-dashed text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
              styles.slot,
            )}
          >
            <PlusIcon className="size-3.75" />
          </button>
        ) : null}
      </div>
      {arrow(-1, edges.left)}
      {arrow(1, edges.right)}
    </div>
  );
}
