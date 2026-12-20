import { msg, useGT, useMessages } from "gt-react";
import { MessageCircleIcon, ScanIcon, Table2Icon, XIcon } from "lucide-react";
import type { ReactNode } from "react";

import { reviewCommentRangeText } from "~/lib/composerContextRecords";
import type { ReviewCommentContext } from "~/reviewCommentContext";

import { ContextChip, ContextChipAction, type ContextChipKind } from "~/components/ContextChip";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "~/components/ui/popover";

import { type FileAnnotationDetail, FileAnnotationDetailCard } from "./FileAnnotationDetailCard";
import { parsePdfRegionAnnotationLocation } from "./filePreviewAnnotation";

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
  /** Markdown copied for this chip when the message is copied. */
  readonly copyMarkdown?: string | undefined;
}) {
  const gt = useGT();
  const label = `${props.detail.fileName} · ${props.detail.location}`;
  const note = fileAnnotationChipNote(props.detail);
  return (
    <ContextChip
      kind={props.kind}
      data-file-annotation-chip=""
      data-markdown-copy={props.copyMarkdown}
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

/** A PDF text or spreadsheet excerpt, with or without a comment, in the composer or a sent message. */
export function DocumentExcerptAnnotationChip(props: {
  readonly record: Pick<ReviewCommentContext, "filePath" | "rangeLabel" | "diff" | "text">;
  readonly spreadsheet: boolean;
  readonly onRemove?: (() => void) | undefined;
  readonly copyMarkdown?: string | undefined;
}) {
  const m = useMessages();
  const fileName = props.record.filePath.split(/[\\/]/).at(-1) || props.record.filePath;
  const location = props.spreadsheet
    ? props.record.rangeLabel
    : reviewCommentRangeText(props.record.rangeLabel, m);
  const excerpt = props.spreadsheet ? props.record.diff.replaceAll("\t", " | ") : props.record.diff;
  return (
    <FileAnnotationContextChip
      kind={props.spreadsheet ? "doc-spreadsheet" : "review-comment"}
      icon={props.spreadsheet ? <Table2Icon /> : <MessageCircleIcon />}
      detail={{ fileName, location, excerpt, comment: props.record.text }}
      accessibleLabel={`${m(props.record.text.trim() ? msg("Review comment") : msg("File excerpt"))}, ${fileName} · ${location}`}
      onRemove={props.onRemove}
      copyMarkdown={props.copyMarkdown}
    />
  );
}

/** A region drawn on a PDF page, shown with its thumbnail when one is available. */
export function PdfRegionAnnotationChip(props: {
  readonly pageUrl: string;
  readonly comment: string;
  readonly imageUrl: string | null | undefined;
  readonly onRemove?: (() => void) | undefined;
  readonly copyMarkdown?: string | undefined;
}) {
  const m = useMessages();
  const parsed = parsePdfRegionAnnotationLocation(props.pageUrl);
  const fileName = parsed ? parsed.filePath.split(/[\\/]/).at(-1) || parsed.filePath : "";
  const location = parsed ? m(msg`Page ${{ page: String(parsed.pageNumber) }} · Region`) : "";
  const imageUrl = props.imageUrl || undefined;
  return (
    <FileAnnotationContextChip
      kind="preview-annotation"
      icon={
        imageUrl ? (
          <img
            src={imageUrl}
            alt=""
            aria-hidden="true"
            className="h-3.5 w-4.5 shrink-0 rounded-xs border border-(--context-chip-accent)/40 bg-white object-cover"
          />
        ) : (
          <ScanIcon />
        )
      }
      detail={{ fileName, location, imageUrl, comment: props.comment }}
      accessibleLabel={`${m(msg("Preview annotation"))}, ${fileName} · ${location}`}
      onRemove={props.onRemove}
      copyMarkdown={props.copyMarkdown}
    />
  );
}
