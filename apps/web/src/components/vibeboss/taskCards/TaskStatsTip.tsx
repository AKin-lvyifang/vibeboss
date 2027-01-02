import { createContext, type PointerEvent, type ReactNode, use, useRef, useState } from "react";

import { PreviewCard, PreviewCardPopup } from "~/components/ui/preview-card";

import css from "./taskStats.module.css";

interface Tip {
  readonly title: string;
  readonly lines: ReadonlyArray<string>;
}
type Show = (tip: (Tip & { readonly anchor: Element }) | null, delay: number) => void;
const ShowContext = createContext<Show>(() => {});

/** One explanation for everything inside it. Pointing at a part shows it; a finger taps instead. */
export function TaskStatsTips({ children }: { readonly children: ReactNode }) {
  const [tip, setTip] = useState<(Tip & { readonly anchor: Element }) | null>(null);
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [show] = useState(() => (next: Parameters<Show>[0], delay: number) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      // Closing keeps the words while it fades.
      if (next !== null) setTip(next);
      setOpen(next !== null);
    }, delay);
  });
  return (
    <ShowContext value={show}>
      {children}
      <PreviewCard open={open} onOpenChange={(next) => !next && setOpen(false)}>
        <PreviewCardPopup
          anchor={tip?.anchor}
          align="start"
          side="bottom"
          variant="float"
          className="pointer-events-none"
        >
          <div className={css.tip} aria-hidden>
            <b>{tip?.title}</b>
            {tip?.lines.map((line) => (
              <p key={line}>{line}</p>
            ))}
          </div>
        </PreviewCardPopup>
      </PreviewCard>
    </ShowContext>
  );
}

/** Handlers for the part an explanation belongs to. */
export function useTaskStatsTip() {
  const show = use(ShowContext);
  return (tip: Tip) => ({
    onPointerEnter: (event: PointerEvent) => {
      if (event.pointerType === "mouse") show({ ...tip, anchor: event.currentTarget }, 160);
    },
    onPointerLeave: (event: PointerEvent) => {
      if (event.pointerType === "mouse") show(null, 80);
    },
    onPointerUp: (event: PointerEvent) => {
      if (event.pointerType !== "mouse") show({ ...tip, anchor: event.currentTarget }, 0);
    },
  });
}

/** Which part of a chart is pointed at. A finger taps it, and taps it again to let go. */
export function usePointedPart<Key>() {
  const [pointed, setPointed] = useState<Key | null>(null);
  return {
    pointed,
    part: (key: Key) => ({
      onPointerEnter: (event: PointerEvent) => event.pointerType === "mouse" && setPointed(key),
      onPointerUp: (event: PointerEvent) => {
        if (event.pointerType !== "mouse") setPointed((old) => (old === key ? null : key));
      },
    }),
    around: {
      onPointerLeave: (event: PointerEvent) => event.pointerType === "mouse" && setPointed(null),
    },
  };
}
