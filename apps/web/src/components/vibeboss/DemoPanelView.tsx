import { demoIndexForKey } from "@t3tools/client-runtime/vibeboss-demo-panel";
import { VIBEBOSS_DEMO_ALL_SLOTS, VIBEBOSS_DEMO_SLOTS } from "@t3tools/contracts/vibebossDemo";
import { useGT } from "gt-react";
import {
  CameraIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  type LucideIcon,
  MousePointerClickIcon,
  RotateCwIcon,
} from "lucide-react";
import {
  type DragEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";

import { TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR } from "~/components/chat/composerFocusRedirect";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { isEditableFocused } from "~/lib/editableFocus";
import { observeResize } from "~/lib/observeResize";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { cn } from "~/lib/utils";
import { type DemoNote, type DemoNoteInProgress, DemoPageStage } from "./DemoPageStage";
import {
  type DemoLibraryEntry,
  type DemoLibraryGroup,
  DemoVersionLibrary,
} from "./DemoVersionLibrary";
import styles from "./DemoPanel.module.css";
import { TaskSizeLights } from "./TaskSizeLights";
import {
  type DemoDrag,
  type DemoDraft,
  DemoLoading,
  type DemoDropTargetProps,
  DemoSlotStrip,
  useDemoDraftName,
} from "./VibeBossDemoSlots";

/** Below this the panel takes its phone layout, whether the window or only the panel is narrow. */
const NARROW_PANEL = 480;

/** Tooltips fade out over the page; a picture waits for that, but not for one that stays. */
const CAPTURE_WAIT_FRAMES = 30;

const nextFrame = (view: Window) =>
  new Promise<void>((resolve) => view.requestAnimationFrame(() => resolve()));

function useNarrow(ref: RefObject<HTMLElement | null>) {
  const [narrow, setNarrow] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the panel is resized on its own, so its layout follows its measured width.
  useEffect(() => {
    if (ref.current === null) return;
    return observeResize(ref.current, (entries) => {
      const width = entries.at(-1)?.contentRect.width ?? 0;
      if (width > 0) setNarrow(width < NARROW_PANEL);
    });
  }, [ref]);
  return narrow;
}

function DemoDecisionBar(props: {
  readonly draft: DemoDraft;
  readonly narrow: boolean;
  readonly note: string;
  readonly sending: boolean;
  readonly onNoteChange: (note: string) => void;
  readonly onAdopt: () => void;
}) {
  const gt = useGT();
  const draftName = useDemoDraftName();
  const { draft, narrow } = props;
  const { decision } = draft;
  if (decision.kind === "none") return null;
  const frame = cn(
    "flex min-h-13 shrink-0 items-center gap-2.5 border-t bg-card py-2 pr-2.5 pl-3.5",
    styles.text,
    narrow && "flex-wrap",
  );
  if (decision.kind === "adopted") {
    return (
      <div className={cn(frame, "flex-nowrap")}>
        <span className="inline-flex shrink-0 items-center gap-1.5 font-medium">
          <CircleCheckIcon className="size-4 text-success" />
          {decision.ship ? gt`Approved for release` : gt`Adopted`}
        </span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">{decision.note}</span>
      </div>
    );
  }
  const version = draft.old && draft.seq !== null ? ` v${draft.seq}` : "";
  const name = `${draftName(draft)}${version}`;
  const label = decision.ship
    ? gt({ context: "button, approves the finished work for release" })`Release`
    : draft.label !== null || draft.draftNumber === null
      ? decision.change
        ? gt`Switch to ${{ name }}`
        : gt`Adopt ${{ name }}`
      : decision.change
        ? gt`Switch to draft ${{ number: `${draft.draftNumber}` }}${{ version }}`
        : gt`Adopt draft ${{ number: `${draft.draftNumber}` }}${{ version }}`;
  return (
    <form
      className={frame}
      onSubmit={(event) => {
        event.preventDefault();
        props.onAdopt();
      }}
    >
      {decision.question === null ? null : (
        <b className={cn("font-semibold", narrow ? "basis-full" : "max-w-1/2 shrink-0")}>
          {decision.question}
        </b>
      )}
      <Input
        autoComplete="off"
        maxLength={6000}
        aria-label={gt`Add a note`}
        placeholder={
          decision.ship
            ? gt`You can add a note`
            : draft.label === null
              ? gt`You can add a note, such as: use the colors of draft 1`
              : gt`You can add a note, such as: use the map of the other version`
        }
        value={props.note}
        readOnly={props.sending}
        onChange={(event) => props.onNoteChange(event.target.value)}
        className="w-auto min-w-0 flex-1"
      />
      <Button
        type="submit"
        size={narrow ? "default" : "sm"}
        variant={decision.change ? "outline" : "default"}
        disabled={props.sending}
      >
        <span className="text-sm">{label}</span>
      </Button>
    </form>
  );
}

function DemoToolButton(props: {
  readonly label: string;
  readonly hint?: string | undefined;
  readonly narrow: boolean;
  readonly pressed?: boolean;
  readonly disabled?: boolean;
  readonly onClick: () => void;
  readonly icon: LucideIcon;
}) {
  const Icon = props.icon;
  return (
    <span className={cn("flex shrink-0 rounded-lg", props.pressed && "bg-primary/12")}>
      <SharedTooltipTrigger
        render={
          <Button
            type="button"
            variant="ghost-muted"
            size={props.narrow ? "icon" : "icon-sm"}
            aria-label={props.label}
            aria-pressed={props.pressed}
            aria-disabled={props.disabled}
            onClick={props.disabled ? undefined : props.onClick}
          >
            <Icon className={cn("size-3.75", props.pressed && "text-info-foreground")} />
          </Button>
        }
        label={props.hint ?? props.label}
        side="bottom"
      />
    </span>
  );
}

/**
 * The Demo panel: a row of slots, and the chosen draft's own page below it. Where drafts come from
 * and what happens to them is up to the caller: a thread's live demos or the bundled sample.
 */
export function DemoPanelView(props: {
  /** Every slot in order; null for a blank one. */
  readonly drafts: ReadonlyArray<DemoDraft | null>;
  readonly selected: number;
  /** `blank` asks for the versions that could go into a blank slot. */
  readonly onSelect: (index: number, blank: boolean) => void;
  readonly arrangeable: boolean;
  readonly canAdd: boolean;
  readonly onAdd: () => void;
  readonly onRemove: (index: number) => void;
  readonly onPlace: (key: string, index: number) => void;
  /** Null on servers that keep no versions. */
  readonly library: {
    readonly open: boolean;
    readonly groups: ReadonlyArray<DemoLibraryGroup> | null;
    readonly freshKeys: ReadonlySet<string>;
    readonly onClose: () => void;
  } | null;
  /** Pages run only while the panel is on screen. */
  readonly running: boolean;
  readonly renderPage: (draft: DemoDraft) => ReactNode;
  readonly renderThumbnail: (draft: DemoLibraryEntry) => ReactNode;
  readonly onOpenSource: ((draft: DemoDraft) => void) | null;
  /** Why the draft's screenshot cannot be taken, or null when it can. Omit to leave the button out. */
  readonly captureBlocked?: ((draft: DemoDraft) => string | null) | undefined;
  /** `shot` is what the page shows now: null when that failed, left out without `capture`. */
  readonly onCapture?: ((draft: DemoDraft, shot?: Blob | null) => void) | undefined;
  /** Takes a picture of an element as it is on screen. Omit where that is not possible. */
  readonly capture?: ((element: Element) => Promise<Blob | null>) | undefined;
  readonly note: string;
  readonly onNoteChange: (note: string) => void;
  /** Both resolve to whether it was sent; what the user wrote stays otherwise. */
  readonly onAdopt: (draft: DemoDraft, index: number, text: string) => Promise<boolean>;
  readonly onAnnotate: (
    draft: DemoDraft,
    index: number,
    note: DemoNote,
    shot: Blob | null,
  ) => Promise<boolean>;
}) {
  const gt = useGT();
  const surface = useRef<HTMLDivElement>(null);
  const narrow = useNarrow(surface);
  const view = useOwnerWindow();
  const { drafts, library, running, selected } = props;
  const draft = drafts[selected] ?? null;
  const libraryOpen = library !== null && (library.open || draft === null);
  const page = draft !== null && draft.pending === null ? draft : null;

  const [annotation, setAnnotation] = useState<{
    readonly key: string;
    readonly note: DemoNoteInProgress | null;
  } | null>(null);
  const annotating =
    annotation !== null && annotation.key === page?.key && page.feedback && !libraryOpen;
  const [sending, setSending] = useState<"adopt" | "note" | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [reloads, setReloads] = useState<Readonly<Record<string, number>>>({});
  const [draggingKey, setDraggingKey] = useState<string | null>(null);
  const [over, setOver] = useState<number | null>(null);
  // Held outside React so starting a drag never re-renders its source.
  const drag = useRef<DemoDrag | null>(null);

  const select = (index: number) => {
    setAnnotation(null);
    props.onSelect(index, drafts[index] === null);
    if (library?.open && drafts[index] !== null) library.onClose();
  };

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing) return;
    if (event.key === "Escape" && annotating) {
      event.preventDefault();
      event.stopPropagation();
      setAnnotation(annotation.note === null ? null : { key: annotation.key, note: null });
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const index = demoIndexForKey(event.key);
    if (index === null || !drafts[index] || isEditableFocused(event.target)) return;
    // A question's options and open menus take digits first.
    const claimed = `[data-pending-user-input-options],${TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR}`;
    if (view.document.querySelector(claimed) !== null) return;
    event.preventDefault();
    select(index);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- slots answer to digits while the panel shows, wherever focus is outside a text field.
  useEffect(() => {
    if (!running) return;
    const listener = (event: KeyboardEvent) => onKeyDown(event);
    view.addEventListener("keydown", listener, true);
    return () => view.removeEventListener("keydown", listener, true);
  }, [running, view]);

  const adopt = async () => {
    if (page === null || sending !== null) return;
    setSending("adopt");
    const sent = await props.onAdopt(page, selected, props.note.trim());
    setSending(null);
    if (sent) props.onNoteChange("");
  };

  /** The page with its pins, without the note box or tooltips over it. */
  const takePicture = async (capture: (element: Element) => Promise<Blob | null>) => {
    flushSync(() => setCapturing(true));
    // Two frames put the change on screen.
    await nextFrame(view);
    await nextFrame(view);
    for (let frame = 0; frame < CAPTURE_WAIT_FRAMES; frame++) {
      if (view.document.querySelector('[data-slot="tooltip-popup"]') === null) break;
      await nextFrame(view);
    }
    const screen = surface.current?.querySelector(
      '[data-demo-page="shown"][data-demo-screen], [data-demo-page="shown"] [data-demo-screen]',
    );
    const shot = screen ? await capture(screen) : null;
    setCapturing(false);
    return shot;
  };

  const capture = async () => {
    if (page === null || capturing || sending !== null) return;
    if (props.capture === undefined) props.onCapture?.(page);
    else props.onCapture?.(page, await takePicture(props.capture));
  };

  const sendNote = async () => {
    const note = annotation?.note;
    const text = note?.text.trim();
    if (page === null || !note || !text || sending !== null || capturing) return;
    setSending("note");
    const shot = props.capture === undefined ? null : await takePicture(props.capture);
    const { x, y } = note;
    const target = await note.target;
    const sent = await props.onAnnotate(
      page,
      selected,
      { x, y, text, ...(target && { target }) },
      shot,
    );
    setSending(null);
    if (sent) setAnnotation(null);
  };

  const startDrag = (event: DragEvent<HTMLElement>, dragged: DemoDrag) => {
    drag.current = dragged;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", dragged.key);
    // Fade the source after the browser has captured its drag image.
    setTimeout(() => setDraggingKey(drag.current?.key ?? null), 0);
  };
  const endDrag = () => {
    drag.current = null;
    setDraggingKey(null);
    setOver(null);
  };
  const dropTarget = (index: number): DemoDropTargetProps | undefined =>
    props.arrangeable
      ? {
          onDragOver: (event) => {
            if (drag.current === null) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
            if (over !== index) setOver(index);
          },
          onDragLeave: (event) => {
            const next = event.relatedTarget;
            if (next instanceof Node && event.currentTarget.contains(next)) return;
            if (over === index) setOver(null);
          },
          onDrop: (event) => {
            const dragged = drag.current;
            if (dragged === null) return;
            event.preventDefault();
            endDrag();
            if (dragged.from !== index) props.onPlace(dragged.key, index);
          },
        }
      : undefined;

  const digits = drafts.flatMap((entry, index) => (entry ? [(index + 1) % 10] : [])).join("");
  const captureBlocked = page === null ? null : (props.captureBlocked?.(page) ?? null);
  return (
    <div
      ref={surface}
      // Typing goes to the composer unless something claims the key; the slots claim their digits.
      data-surface-launcher-keys={props.running && digits !== "" ? digits : undefined}
      className="flex h-full min-h-0 flex-col"
    >
      <DemoSlotStrip
        drafts={drafts}
        selected={selected}
        minimum={VIBEBOSS_DEMO_SLOTS.length}
        maximum={VIBEBOSS_DEMO_ALL_SLOTS.length}
        arrangeable={props.arrangeable}
        canAdd={props.canAdd}
        renderThumbnail={props.renderThumbnail}
        draggingKey={draggingKey}
        over={over}
        dropTarget={dropTarget}
        onDragStart={startDrag}
        onDragEnd={endDrag}
        onSelect={select}
        onRemove={props.onRemove}
        onAdd={props.onAdd}
      />
      <div className="relative min-h-0 flex-1">
        {/* The page stays loaded behind the library, so going back finds it as it was. */}
        <div
          inert={libraryOpen}
          className={cn("absolute inset-0 flex flex-col", libraryOpen && "invisible")}
        >
          {draft === null ? null : (
            <div
              className={cn(
                "flex shrink-0 items-center gap-1 border-b pr-2 pl-3",
                styles.text,
                narrow ? "h-11.5" : "h-10",
              )}
            >
              <button
                type="button"
                aria-label={gt`Open the thread that made this draft: ${{ title: draft.source.title }}`}
                disabled={props.onOpenSource === null}
                onClick={() => props.onOpenSource?.(draft)}
                className={cn(
                  "-ml-1.5 flex min-w-0 items-center gap-1.75 px-1.5 font-medium outline-none enabled:hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                  styles.source,
                  narrow ? "h-9" : "h-7",
                )}
              >
                <span className="flex size-3.75 shrink-0 items-center *:size-3.75">
                  {draft.source.icon}
                </span>
                {draft.source.size === null ? null : <TaskSizeLights size={draft.source.size} />}
                <span className="min-w-0 truncate">{draft.source.title}</span>
                {props.onOpenSource === null ? null : (
                  <ChevronRightIcon className="size-3.25 shrink-0 text-muted-foreground" />
                )}
              </button>
              <span className="flex-1" />
              {page === null ? null : (
                <>
                  {page.pins.length === 0 ? null : (
                    <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
                      {gt`${{ count: page.pins.length }} noted`}
                    </span>
                  )}
                  {page.feedback ? (
                    <DemoToolButton
                      label={gt`Add notes on the page`}
                      narrow={narrow}
                      pressed={annotating}
                      onClick={() =>
                        setAnnotation(annotating ? null : { key: page.key, note: null })
                      }
                      icon={MousePointerClickIcon}
                    />
                  ) : null}
                  {props.onCapture === undefined ? null : (
                    <DemoToolButton
                      label={gt`Screenshot`}
                      hint={captureBlocked ?? undefined}
                      disabled={captureBlocked !== null}
                      narrow={narrow}
                      onClick={() => void capture()}
                      icon={CameraIcon}
                    />
                  )}
                  <DemoToolButton
                    label={gt`Reload`}
                    narrow={narrow}
                    onClick={() =>
                      setReloads({ ...reloads, [page.key]: (reloads[page.key] ?? 0) + 1 })
                    }
                    icon={RotateCwIcon}
                  />
                </>
              )}
            </div>
          )}
          <DemoPageStage
            drafts={drafts.filter((entry) => entry !== null)}
            current={page}
            running={props.running}
            narrow={narrow}
            reloads={reloads}
            renderPage={props.renderPage}
            annotating={annotating}
            note={annotation?.note ?? null}
            sending={sending === "note"}
            capturing={capturing}
            onNoteChange={(note) => page && setAnnotation({ key: page.key, note })}
            onSendNote={() => void sendNote()}
          />
          {draft?.pending ? (
            <div
              className="absolute inset-x-0 bottom-0 overflow-hidden bg-muted"
              style={{ top: narrow ? 46 : 40 }}
            >
              <DemoLoading status={draft.pending} />
            </div>
          ) : null}
          {page?.feedback ? (
            <DemoDecisionBar
              draft={page}
              narrow={narrow}
              note={props.note}
              sending={sending === "adopt"}
              onNoteChange={props.onNoteChange}
              onAdopt={() => void adopt()}
            />
          ) : null}
        </div>
        {libraryOpen ? (
          <div data-demo-library="" className="absolute inset-0 flex flex-col">
            <DemoVersionLibrary
              groups={library.groups}
              shownKeys={drafts.map((entry) => entry?.key ?? null)}
              target={selected}
              freshKeys={library.freshKeys}
              narrow={narrow}
              arrangeable={props.arrangeable}
              draggingKey={draggingKey}
              renderThumbnail={props.renderThumbnail}
              onPlace={(key) => props.onPlace(key, selected)}
              onDragStart={startDrag}
              onDragEnd={endDrag}
              onBack={draft === null ? null : library.onClose}
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}
