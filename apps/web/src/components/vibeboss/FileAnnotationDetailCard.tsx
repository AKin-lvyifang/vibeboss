import { useGT } from "gt-react";
import { XIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";

import { Button } from "~/components/ui/button";
import { usePortalContainer } from "~/components/ui/portal-container";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { cn } from "~/lib/utils";

import { resolveFileAnnotationPopoverPosition } from "./filePreviewAnnotation";

export interface FileAnnotationDetail {
  readonly fileName: string;
  readonly location: string;
  readonly imageUrl?: string | null | undefined;
  readonly excerpt?: string | null | undefined;
  readonly comment?: string | null | undefined;
}

/** File name and location on top, then the captured image, the excerpt, and the annotation. */
export function FileAnnotationDetailCard(
  props: FileAnnotationDetail & {
    readonly onClose?: (() => void) | undefined;
    readonly framed?: boolean | undefined;
  },
) {
  const gt = useGT();
  const comment = props.comment?.trim() ?? "";
  const excerpt = props.excerpt?.trim() ?? "";
  return (
    <div
      data-file-annotation-detail=""
      className={cn(
        "min-w-0 text-xs text-popover-foreground",
        props.framed !== false &&
          "w-82.5 max-w-full rounded-xl border border-border bg-popover px-3 py-2.75 shadow-lg",
      )}
    >
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className="truncate text-xs font-semibold">{props.fileName}</span>
        {props.onClose ? (
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            className="size-5.5 shrink-0"
            aria-label={gt`Close`}
            onClick={props.onClose}
          >
            <XIcon aria-hidden="true" />
          </Button>
        ) : null}
      </div>
      <div className="mb-2 text-2xs text-muted-foreground">{props.location}</div>
      {props.imageUrl ? (
        <img
          src={props.imageUrl}
          alt={gt`Selected region thumbnail`}
          className="mb-2 block max-h-32.5 w-full rounded-md border border-border bg-white object-contain"
        />
      ) : null}
      {excerpt ? (
        <div className="mb-2 max-h-21 overflow-auto rounded-md border border-border bg-muted px-2.25 py-1.75 text-2xs leading-normal whitespace-pre-wrap text-muted-foreground">
          {excerpt}
        </div>
      ) : null}
      {comment ? (
        <div className="rounded-md border-l-2 border-primary bg-primary/6 px-2.25 py-1.75 leading-normal whitespace-pre-wrap wrap-break-word text-foreground">
          {comment}
        </div>
      ) : (
        <div className="text-2xs text-muted-foreground">
          {gt`Quotes the original content only, without an annotation`}
        </div>
      )}
    </div>
  );
}

/** The detail card floating under an annotation mark in the document. */
export function FileAnnotationDetailPopover(
  props: FileAnnotationDetail & {
    readonly anchor: { readonly x: number; readonly y: number };
    readonly onClose: () => void;
  },
) {
  const gt = useGT();
  const view = useOwnerWindow();
  const portalContainer = usePortalContainer();
  const ref = useRef<HTMLDivElement | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the detail card and centers it under the clicked mark inside the owner viewport before paint
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const position = resolveFileAnnotationPopoverPosition({
      anchor: props.anchor,
      size: { width: node.offsetWidth || 330, height: node.offsetHeight || 200 },
      viewport: { width: view.innerWidth, height: view.innerHeight },
    });
    node.style.left = `${position.x}px`;
    node.style.top = `${position.y}px`;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the detail card on outside pointer down or Escape
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && ref.current?.contains(target)) return;
      props.onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        props.onClose();
      }
    };
    view.document.addEventListener("pointerdown", onPointerDown, true);
    view.document.addEventListener("keydown", onKeyDown, true);
    return () => {
      view.document.removeEventListener("pointerdown", onPointerDown, true);
      view.document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [props, view]);

  return createPortal(
    <div ref={ref} role="dialog" aria-label={gt`Annotation details`} className="fixed z-50">
      <FileAnnotationDetailCard {...props} />
    </div>,
    portalContainer ?? view.document.body,
  );
}
