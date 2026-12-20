import { isMacPlatform } from "@t3tools/shared/keybindings";
import { useGT } from "gt-react";
import { MessageCircleIcon, QuoteIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import type { FileSelectionPlacement } from "~/components/files/FileSelectionToolbar";
import { Button } from "~/components/ui/button";
import { usePortalContainer } from "~/components/ui/portal-container";
import { Textarea } from "~/components/ui/textarea";
import { useOwnerWindow } from "~/lib/ownerWindow";
import {
  resolveSelectionToolbarMaxWidth,
  resolveSelectionToolbarPosition,
  type SelectionPoint,
} from "~/lib/selectionActions";

const POPOVER_MARGIN_PX = 12;
const POPOVER_GAP_PX = 8;

export interface FileAnnotationAnchor {
  readonly x: number;
  readonly y: number;
  readonly top?: number;
}

export function FileAnnotationToolbar(props: {
  readonly placement: FileSelectionPlacement;
  readonly release?: SelectionPoint | null;
  readonly onToolbarNode?: ((node: HTMLDivElement | null) => void) | undefined;
  readonly onQuote: () => void;
  readonly onAnnotate: () => void;
  readonly onDismiss: () => void;
}) {
  const gt = useGT();
  const view = useOwnerWindow();
  const portalContainer = usePortalContainer();
  const localRef = useRef<HTMLDivElement | null>(null);
  const { onToolbarNode } = props;

  const setRef = (node: HTMLDivElement | null) => {
    localRef.current = node;
    onToolbarNode?.(node);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the floating toolbar and places it beside the active document selection before paint
  useLayoutEffect(() => {
    const toolbar = localRef.current;
    if (!toolbar) return;
    const viewport = { width: view.innerWidth, height: view.innerHeight };
    toolbar.style.left = "0px";
    toolbar.style.maxWidth = `${resolveSelectionToolbarMaxWidth({
      bounds: props.placement.bounds,
      viewport,
    })}px`;
    const position = resolveSelectionToolbarPosition({
      ...props.placement,
      release: props.release ?? null,
      size: { width: toolbar.offsetWidth, height: toolbar.offsetHeight },
      viewport,
    });
    toolbar.style.left = `${position.x}px`;
    toolbar.style.top = `${position.y}px`;
  });

  return createPortal(
    <div
      ref={setRef}
      role="toolbar"
      aria-label={gt`Selection actions`}
      data-file-annotation-toolbar=""
      className="fixed z-50 flex items-center gap-0.5 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg"
      onPointerDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          props.onDismiss();
        }
      }}
    >
      <Button
        type="button"
        size="sm"
        variant="ghost"
        aria-label={gt`Quote selection in composer`}
        onClick={props.onQuote}
      >
        <QuoteIcon aria-hidden="true" />
        {gt({ context: "verb, quotes selected document content into the prompt" })`Quote`}
      </Button>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        aria-label={gt`Annotate selection`}
        onClick={props.onAnnotate}
      >
        <MessageCircleIcon className="text-primary" aria-hidden="true" />
        <span className="text-primary">
          {gt({ context: "verb, adds an annotation note on selected document content" })`Annotate`}
        </span>
      </Button>
    </div>,
    portalContainer ?? view.document.body,
  );
}

export function FileAnnotationPopover(props: {
  readonly anchor: FileAnnotationAnchor;
  readonly fileName: string;
  readonly locationLabel: string;
  readonly excerpt: string;
  readonly thumbUrl?: string | null;
  readonly onSubmit: (comment: string) => void;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const view = useOwnerWindow();
  const portalContainer = usePortalContainer();
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [comment, setComment] = useState("");
  const shortcutLabel = isMacPlatform(view.navigator.platform) ? "⌘ + Enter" : "Ctrl + Enter";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the popover and clamps its fixed coordinates inside the owner viewport before paint
  useLayoutEffect(() => {
    const node = popoverRef.current;
    if (!node) return;
    const width = node.offsetWidth || 344;
    const height = node.offsetHeight || 200;
    const x = Math.max(
      POPOVER_MARGIN_PX,
      Math.min(view.innerWidth - width - POPOVER_MARGIN_PX, props.anchor.x - width / 2),
    );
    const preferBelow = props.anchor.y + POPOVER_GAP_PX;
    const fitsBelow = preferBelow + height <= view.innerHeight - POPOVER_MARGIN_PX;
    const aboveTop = (props.anchor.top ?? props.anchor.y) - height - POPOVER_GAP_PX;
    const y = fitsBelow
      ? Math.max(POPOVER_MARGIN_PX, preferBelow)
      : Math.max(
          POPOVER_MARGIN_PX,
          Math.min(view.innerHeight - height - POPOVER_MARGIN_PX, aboveTop),
        );
    node.style.left = `${x}px`;
    node.style.top = `${y}px`;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focuses the annotation textarea on mount and dismisses on outside pointer down or Escape
  useEffect(() => {
    textareaRef.current?.focus({ preventScroll: true });
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && popoverRef.current?.contains(target)) return;
      props.onCancel();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        event.stopPropagation();
        props.onCancel();
      }
    };
    view.document.addEventListener("pointerdown", onPointerDown, true);
    view.document.addEventListener("keydown", onKeyDown, true);
    return () => {
      view.document.removeEventListener("pointerdown", onPointerDown, true);
      view.document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [props, view]);

  const submit = () => {
    props.onSubmit(comment.trim());
  };

  return createPortal(
    <div
      ref={popoverRef}
      role="dialog"
      aria-label={gt`Add annotation`}
      data-file-annotation-popover=""
      className="fixed z-50 w-[min(344px,calc(100vw-24px))] overflow-hidden rounded-xl border border-border bg-popover/96 text-popover-foreground shadow-lg backdrop-blur-md"
      onPointerDown={(event) => event.stopPropagation()}
    >
      <div className="flex items-center gap-2.5 border-b border-border bg-muted/60 px-3 py-2 text-xs">
        {props.thumbUrl ? (
          <div className="grid h-9.5 w-13 shrink-0 place-items-center overflow-hidden rounded-sm border border-border bg-white">
            <img
              src={props.thumbUrl}
              alt={gt`Selected region thumbnail`}
              className="size-full object-contain"
            />
          </div>
        ) : null}
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold text-foreground">
            {props.fileName} · {props.locationLabel}
          </div>
          {props.excerpt ? (
            <div className="mt-0.5 truncate text-2xs text-muted-foreground">{props.excerpt}</div>
          ) : null}
        </div>
      </div>
      <div className="p-2.5">
        <Textarea
          ref={textareaRef}
          size="sm"
          rows={2}
          value={comment}
          placeholder={gt`Describe how you want the Agent to change this…`}
          onChange={(event) => setComment(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              props.onCancel();
              return;
            }
            if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
              event.preventDefault();
              event.stopPropagation();
              submit();
            }
          }}
        />
        <div className="mt-2 flex items-center gap-1.5">
          <span className="mr-auto text-2xs text-muted-foreground">
            {gt`${{ shortcut: shortcutLabel }} to add`}
          </span>
          <Button type="button" size="xs" variant="ghost" onClick={props.onCancel}>
            {gt`Cancel`}
          </Button>
          <Button type="button" size="xs" variant="default" onClick={submit}>
            {gt`Add to chat`}
          </Button>
        </div>
      </div>
    </div>,
    portalContainer ?? view.document.body,
  );
}
