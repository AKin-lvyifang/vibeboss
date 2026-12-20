import { useGT } from "gt-react";
import { XIcon } from "lucide-react";
import type { ReactNode } from "react";

import { ContextChip, ContextChipAction, type ContextChipKind } from "~/components/ContextChip";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "~/components/ui/popover";

import { type FileAnnotationDetail, FileAnnotationDetailCard } from "./FileAnnotationDetailCard";

const NOTE_PREVIEW_CHARS = 18;

/** The short note after a pending annotation chip: its comment, else the start of the excerpt. */
function fileAnnotationChipNote(detail: FileAnnotationDetail): string {
  const comment = detail.comment?.trim().replace(/\s+/g, " ") ?? "";
  if (comment) return comment;
  const excerpt = detail.excerpt?.trim().replace(/\s+/g, " ") ?? "";
  return Array.from(excerpt).slice(0, NOTE_PREVIEW_CHARS).join("");
}

/**
 * A pending PDF or spreadsheet annotation in the composer: a tinted, bordered chip with the file
 * and location, a short note, and a remove button that stays visible.
 */
export function FileAnnotationContextChip(props: {
  readonly kind: ContextChipKind;
  readonly icon: ReactNode;
  readonly detail: FileAnnotationDetail;
  readonly accessibleLabel: string;
  readonly onRemove?: (() => void) | undefined;
}) {
  const gt = useGT();
  const label = `${props.detail.fileName} · ${props.detail.location}`;
  const note = fileAnnotationChipNote(props.detail);
  return (
    <ContextChip
      kind={props.kind}
      data-file-annotation-chip=""
      className="h-6 gap-1.25 rounded-md border border-(--context-chip-accent)/24 bg-(--context-chip-accent)/11 px-1.75 align-middle text-xs leading-none transition-colors hover:border-(--context-chip-accent)/38 hover:bg-(--context-chip-accent)/17 [&_svg]:size-3.25 [&_svg]:text-(--context-chip-accent)"
    >
      <Popover>
        <PopoverTrigger
          render={<button type="button" />}
          aria-label={gt`${{ label: props.accessibleLabel }}. Show details`}
          className="inline-flex min-w-0 cursor-pointer items-center gap-1.25 rounded-sm focus-visible:outline-2 focus-visible:outline-current"
        >
          {props.icon}
          <span className="max-w-66 truncate">{label}</span>
          {note ? (
            <span className="max-w-32.5 truncate text-2xs font-normal opacity-80">「{note}」</span>
          ) : null}
        </PopoverTrigger>
        <PopoverPopup side="top" width="lg" padding="compact">
          <PopoverTitle className="sr-only">{props.accessibleLabel}</PopoverTitle>
          <FileAnnotationDetailCard {...props.detail} framed={false} />
        </PopoverPopup>
      </Popover>
      {props.onRemove ? (
        <ContextChipAction
          aria-label={gt`Remove ${{ label }}`}
          className="ml-px size-3.75 opacity-65 hover:opacity-100"
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            props.onRemove?.();
          }}
        >
          <XIcon aria-hidden="true" />
        </ContextChipAction>
      ) : null}
    </ContextChip>
  );
}
