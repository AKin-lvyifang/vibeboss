import type { VibeBossKnowledgeScanStatus } from "@t3tools/contracts";
import { VIBE_BOSS_KNOWLEDGE_PAGE_SIZE } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";

import { Button } from "../../ui/button";
import { Spinner } from "../../ui/spinner";

export function KnowledgePager(props: {
  readonly total: number;
  readonly offset: number;
  readonly onChange: (offset: number) => void;
}) {
  const gt = useGT();
  const { offset, total, onChange } = props;
  if (total <= VIBE_BOSS_KNOWLEDGE_PAGE_SIZE) return null;
  const start = offset + 1;
  const end = Math.min(offset + VIBE_BOSS_KNOWLEDGE_PAGE_SIZE, total);
  return (
    <div className="flex items-center justify-end gap-2">
      <Button
        variant="outline"
        size="icon-sm"
        aria-label={gt`Previous page`}
        disabled={offset === 0}
        onClick={() => onChange(Math.max(0, offset - VIBE_BOSS_KNOWLEDGE_PAGE_SIZE))}
      >
        <ChevronLeftIcon />
      </Button>
      <span className="text-muted-foreground text-sm tabular-nums" aria-live="polite">
        <T>
          <Var>{start}</Var>–<Var>{end}</Var> of <Var>{total}</Var>
        </T>
      </span>
      <Button
        variant="outline"
        size="icon-sm"
        aria-label={gt`Next page`}
        disabled={end === total}
        onClick={() => onChange(end)}
      >
        <ChevronRightIcon />
      </Button>
    </div>
  );
}

export function KnowledgePageStatus(props: {
  readonly status: VibeBossKnowledgeScanStatus | undefined;
  readonly pending: boolean;
  readonly error: string | null;
}) {
  if (props.error !== null || props.status === "unavailable") {
    return (
      <p role="alert" className="text-destructive text-sm">
        <T>Could not read the knowledge folder.</T>
      </p>
    );
  }
  if (props.pending) {
    return (
      <p role="status" className="flex items-center gap-2 text-muted-foreground text-sm">
        <Spinner />
        <T>Reading files…</T>
      </p>
    );
  }
  if (props.status === "partial") {
    return (
      <p role="status" className="text-warning-foreground text-sm">
        <T>Only part of the folder could be read. Refresh to check again.</T>
      </p>
    );
  }
  return null;
}
