import { keepDemoPages, type DemoPage } from "@t3tools/client-runtime/vibeboss-demo-panel";
import { useGT } from "gt-react";
import { type MouseEvent, type ReactNode, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { cn } from "~/lib/utils";
import styles from "./DemoPanel.module.css";
import type { DemoDraft } from "./VibeBossDemoSlots";

/** Pages that stay loaded: the one on screen and the two seen before it. */
const KEPT_PAGES = 3;
const NO_PAGES: ReadonlyArray<DemoPage> = [];

/** Phones are shown 280 wide while the page lays itself out for a real one. */
const PHONE_WIDTH = 390;
const PHONE_SCALE = 278 / PHONE_WIDTH;
const PHONE_FRAME = "flex min-h-full items-start justify-center px-3 py-5";

export interface DemoNote {
  readonly x: number;
  readonly y: number;
  readonly text: string;
}

const pinClassName = cn(
  "pointer-events-auto absolute flex size-5.5 -translate-1/2 items-center justify-center rounded-full bg-primary font-semibold text-primary-foreground text-xs tabular-nums",
  styles.pin,
);

function DemoNotes(props: {
  readonly draft: DemoDraft;
  readonly narrow: boolean;
  readonly active: boolean;
  /** The note being written, or null while waiting for a click. */
  readonly note: DemoNote | null;
  readonly sending: boolean;
  readonly onNoteChange: (note: DemoNote) => void;
  readonly onSend: () => void;
}) {
  const gt = useGT();
  const page = useRef<HTMLDivElement>(null);
  const { draft, note, active } = props;
  const place = (event: MouseEvent<HTMLDivElement>) => {
    const box = page.current?.getBoundingClientRect();
    if (!active || props.sending || box === undefined || box.width === 0) return;
    const x = ((event.clientX - box.left) / box.width) * 100;
    const y = ((event.clientY - box.top) / box.height) * 100;
    if (x < 0 || x > 100 || y < 0 || y > 100) return;
    props.onNoteChange({ x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, text: "" });
  };
  // The note box is placed in the whole area, so it can be wider than a phone's page.
  const left = note && (draft.mobile ? `calc(50% + ${(note.x - 50) * 2.8}px)` : `${note.x}%`);
  const top = note && (draft.mobile ? `${20 + note.y * 5}px` : `${note.y}%`);
  const width = "min(330px, 86%)";
  // Notes are only ever added, so each keeps its number.
  const numbered = draft.pins.map((pin, index) => ({ ...pin, number: index + 1 }));
  return (
    // The keyboard has nothing to do here: a note belongs to a place on the page.
    <div
      data-demo-notes=""
      onClick={place}
      className={cn(
        "absolute inset-0 z-1",
        draft.mobile && PHONE_FRAME,
        active ? "cursor-crosshair ring-2 ring-primary/55 ring-inset" : "pointer-events-none",
      )}
    >
      <div ref={page} className={cn("relative", draft.mobile ? "w-70" : "size-full")}>
        {numbered.map(({ number, ...pin }) => (
          <SharedTooltipTrigger
            key={number}
            render={
              <span
                className={pinClassName}
                style={{ left: `${pin.x}%`, top: `${pin.y}%` }}
                onClick={(event) => event.stopPropagation()}
              />
            }
            label={pin.text}
          >
            {number}
          </SharedTooltipTrigger>
        ))}
        {note === null ? null : (
          <span className={pinClassName} style={{ left: `${note.x}%`, top: `${note.y}%` }}>
            {draft.pins.length + 1}
          </span>
        )}
      </div>
      {note === null ? null : (
        <form
          onClick={(event) => event.stopPropagation()}
          onSubmit={(event) => {
            event.preventDefault();
            props.onSend();
          }}
          className={cn(
            "absolute flex cursor-default gap-1.5 border bg-card p-1.5",
            styles.noteForm,
            styles.text,
          )}
          style={{
            ...(props.narrow
              ? { left: 10, right: 10 }
              : {
                  width,
                  left: `clamp(8px, calc(${left} - ${note.x > 50 ? width : "0px"}), calc(100% - ${width} - 8px))`,
                }),
            // Below the pin, or above it where the page ends.
            top: note.y > 82 ? `calc(${top} - 62px)` : `calc(${top} + 16px)`,
          }}
        >
          <Input
            unstyled
            autoFocus
            autoComplete="off"
            maxLength={2000}
            // A new place starts a new note with the cursor in it.
            key={`${note.x}:${note.y}`}
            aria-label={gt`What to change here`}
            placeholder={gt`What to change here`}
            value={note.text}
            readOnly={props.sending}
            onChange={(event) => props.onNoteChange({ ...note, text: event.target.value })}
            className="min-w-0 flex-1"
          />
          <Button
            type="submit"
            size={props.narrow ? "default" : "sm"}
            className="self-center"
            disabled={props.sending}
          >
            <span className="text-sm">
              {draft.source.size === null ? gt`Send` : gt`Send to the project lead`}
            </span>
          </Button>
        </form>
      )}
    </div>
  );
}

/**
 * The chosen draft's own page. Pages seen last stay loaded behind it, so what was typed and how far
 * it was scrolled is still there; all of them stop once `running` ends.
 */
export function DemoPageStage(props: {
  readonly drafts: ReadonlyArray<DemoDraft>;
  readonly current: DemoDraft | null;
  readonly running: boolean;
  readonly narrow: boolean;
  /** Counts up per page each time it is loaded again. */
  readonly reloads: Readonly<Record<string, number>>;
  readonly renderPage: (draft: DemoDraft) => ReactNode;
  readonly annotating: boolean;
  readonly note: DemoNote | null;
  readonly sending: boolean;
  readonly onNoteChange: (note: DemoNote) => void;
  readonly onSendNote: () => void;
}) {
  const [pages, setPages] = useState(NO_PAGES);
  const { current } = props;
  const kept = !props.running
    ? NO_PAGES
    : current === null
      ? pages
      : keepDemoPages(pages, current.key, KEPT_PAGES);
  if (kept !== pages) setPages(kept);
  const notes = (draft: DemoDraft) => (
    <DemoNotes
      draft={draft}
      narrow={props.narrow}
      active={props.annotating}
      note={props.annotating ? props.note : null}
      sending={props.sending}
      onNoteChange={props.onNoteChange}
      onSend={props.onSendNote}
    />
  );
  return (
    <div className="relative min-h-0 flex-1 overflow-hidden bg-background">
      {kept.map((page) => {
        const draft = props.drafts.find((candidate) => candidate.key === page.key);
        if (draft === undefined) return null;
        const shown = page.key === current?.key;
        return (
          <div
            key={`${page.key}:${props.reloads[page.key] ?? 0}`}
            data-demo-page={shown ? "shown" : "kept"}
            inert={!shown}
            className={cn(
              "absolute inset-0",
              draft.mobile && cn("overflow-y-auto", styles.phoneArea),
              shown ? page.seen > 1 && styles.enter : "invisible",
            )}
          >
            {draft.mobile ? (
              <div className={cn("relative", PHONE_FRAME)}>
                <div
                  className={cn(
                    "relative h-125 w-70 overflow-hidden border border-input bg-card",
                    styles.phone,
                  )}
                >
                  <div
                    className="absolute top-0 left-0 origin-top-left"
                    style={{
                      width: PHONE_WIDTH,
                      height: `${100 / PHONE_SCALE}%`,
                      transform: `scale(${PHONE_SCALE})`,
                    }}
                  >
                    {props.renderPage(draft)}
                  </div>
                </div>
                {shown ? notes(draft) : null}
              </div>
            ) : (
              <>
                {props.renderPage(draft)}
                {shown ? notes(draft) : null}
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** A draft's page. It runs its own scripts, but never with the app's origin. */
export function DemoPageFrame({ url, title }: { readonly url: string; readonly title: string }) {
  return (
    <iframe
      src={url}
      // Read out with the frame; a page's own title says what it shows.
      title={title}
      sandbox="allow-scripts allow-forms allow-popups allow-downloads"
      className="absolute inset-0 size-full border-0 bg-white"
    />
  );
}
