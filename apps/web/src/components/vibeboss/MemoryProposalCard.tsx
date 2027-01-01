import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { MemoryProposal, MemoryProposalItem } from "@t3tools/contracts/vibebossMemoryProposal";
import { T, useGT } from "gt-react";
import { BookmarkPlusIcon, CheckIcon, ScrollTextIcon, Undo2Icon, XIcon } from "lucide-react";
import { useState } from "react";

import {
  previewKey,
  type PreviewState,
  useMemoryProposalPreview,
  useMemoryProposalPreviews,
} from "../../vibebossMemoryProposalPreview";
import {
  memoryProposalKey,
  newestProposal,
  useMemoryProposalStore,
} from "../../vibebossMemoryProposalStore";
import { Button } from "../ui/button";
import {
  isRuleItem,
  isSignedText,
  isTextTruncated,
  memoryTextSummary,
  pendingItems,
  proposalHeading,
  showsChange,
} from "./memoryProposal.logic";
import {
  changeLines,
  MemoryDestination,
  MemoryDiff,
  type MemoryProposalActions,
  MemoryScope,
  openMemoryProposalPreview,
  previewRefFor,
  useMemoryProposalActions,
  useOpenWrittenMemory,
} from "./MemoryProposalParts";
import { MemoryText } from "./MemoryText";

interface CardContext {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef | null;
  readonly proposal: MemoryProposal;
  readonly actions: MemoryProposalActions;
  /** False for a thread this session may only read: buttons go, the record stays. */
  readonly canOperate: boolean;
}

/** The newest copy of a card: the timeline's, or what a click just got back. */
function useLiveProposal(environmentId: EnvironmentId, proposal: MemoryProposal) {
  const answered = useMemoryProposalStore(
    (state) =>
      state.answered[memoryProposalKey(environmentId, proposal.threadId, proposal.proposalId)],
  );
  return newestProposal(proposal, answered) ?? proposal;
}

/**
 * An agent's proposal to write memory. Manual cards ask item by item; auto ones were already
 * written and leave a trace that can be undone and redone.
 */
export function MemoryProposalCard(props: {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef | null;
  readonly proposal: MemoryProposal;
  readonly canOperate: boolean;
}) {
  const proposal = useLiveProposal(props.environmentId, props.proposal);
  const actions = useMemoryProposalActions(props.environmentId);
  const ctx: CardContext = {
    environmentId: props.environmentId,
    threadRef: props.threadRef,
    proposal,
    actions,
    canOperate: props.canOperate && actions.permitted,
  };
  const failure =
    actions.failure === null ? null : (
      <p role="alert" className="text-destructive text-xs">
        {actions.failure}
      </p>
    );
  if (proposal.origin === "auto") {
    return (
      <div className="flex flex-col gap-2" data-memory-proposal={proposal.proposalId}>
        {proposal.items.map((item) => (
          <AutoTrace key={item.itemId} ctx={ctx} item={item} />
        ))}
        {failure}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1.5">
      <ManualCard ctx={ctx} />
      {failure}
    </div>
  );
}

function ManualCard({ ctx }: { readonly ctx: CardContext }) {
  const gt = useGT();
  const { proposal, actions } = ctx;
  const heading = proposalHeading(proposal);
  const pending = pendingItems(proposal);
  const title =
    heading.kind === "done"
      ? gt({ context: "memory proposal card: every item answered" })`Handled`
      : heading.kind === "rules"
        ? gt`Change lead rules`
        : heading.many
          ? gt`${{ count: heading.count }} to confirm`
          : gt({ context: "memory proposal card waiting for an answer" })`To confirm`;
  const Icon = heading.kind === "rules" ? ScrollTextIcon : BookmarkPlusIcon;
  const from = proposal.note ?? proposal.source;
  // Saving all would also write changes the user has not seen while their preview is missing.
  const unseenChange = useMemoryProposalPreviews((state) =>
    pending.some(
      (item) =>
        showsChange(item) &&
        state.entries[previewKey(previewRefFor(ctx.environmentId, proposal, item))]?.status !==
          "ready",
    ),
  );
  return (
    <div
      className="overflow-hidden rounded-xl border bg-card text-sm"
      data-memory-proposal={proposal.proposalId}
    >
      <div className="flex items-center gap-2 border-b py-2 ps-3.5 pe-2">
        <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <h3 className="font-medium">{title}</h3>
        <span className="min-w-0 flex-1 truncate text-muted-foreground text-xs">
          {from === "" ? null : gt`From ${{ from }}`}
        </span>
        {ctx.canOperate && pending.length > 1 ? (
          <Button
            size="sm"
            variant="outline"
            disabled={actions.busy(proposal) || unseenChange}
            onClick={() => void actions.acceptAll(proposal)}
          >
            <T>Save all</T>
          </Button>
        ) : null}
      </div>
      <div className="divide-y">
        {proposal.items.map((item) =>
          item.state === "pending" ? (
            <PendingItem key={item.itemId} ctx={ctx} item={item} />
          ) : (
            <AnsweredItem key={item.itemId} ctx={ctx} item={item} />
          ),
        )}
      </div>
    </div>
  );
}

/** Before and after of a change to existing words, read in full from the preview. */
function ItemChange(props: {
  readonly item: MemoryProposalItem;
  readonly preview: PreviewState | null;
  readonly onRetry: () => void;
}) {
  const gt = useGT();
  const { item, preview } = props;
  if (preview === null || preview.status !== "ready") {
    return (
      <div className="flex flex-col gap-1.5">
        <p className="whitespace-pre-wrap leading-7">{item.text}</p>
        {preview?.status === "failed" ? (
          <div className="flex flex-wrap items-center gap-2">
            <p role="alert" className="text-destructive text-xs">
              {preview.error === ""
                ? gt`Could not read what this changes, so it cannot be saved yet.`
                : gt`Could not read what this changes, so it cannot be saved yet: ${{
                    detail: preview.error,
                  }}`}
            </p>
            <Button size="xs" variant="outline" onClick={props.onRetry}>
              {gt({ context: "read a memory preview again" })`Try again`}
            </Button>
          </div>
        ) : (
          <p className="text-muted-foreground text-xs">{gt`Reading what this changes…`}</p>
        )}
      </div>
    );
  }
  const { data } = preview;
  const lines = changeLines(data.changes);
  return (
    <div className="flex flex-col gap-2">
      {lines.length > 0 ? <MemoryDiff lines={lines} /> : <p className="leading-7">{item.text}</p>}
      {data.memberChanges === undefined ? null : (
        <div className="flex flex-col gap-1">
          <span className="text-muted-foreground text-xs">{gt`Member changes`}</span>
          <MemoryDiff lines={changeLines(data.memberChanges)} />
        </div>
      )}
    </div>
  );
}

function PendingItem(props: { readonly ctx: CardContext; readonly item: MemoryProposalItem }) {
  const gt = useGT();
  const { ctx, item } = props;
  const { proposal, actions } = ctx;
  const busy = actions.busy(proposal, item);
  const change = showsChange(item);
  const preview = useMemoryProposalPreview(
    change ? previewRefFor(ctx.environmentId, proposal, item) : null,
  );
  // A change is saved only once the user could see it.
  const blind = change && preview.state?.status !== "ready";
  const open =
    ctx.threadRef === null
      ? undefined
      : () =>
          ctx.threadRef !== null &&
          openMemoryProposalPreview(ctx.threadRef, ctx.environmentId, proposal, item);
  return (
    <div className="px-3.5 py-3" data-memory-item={item.itemId} data-state="pending">
      {change ? (
        <ItemChange item={item} preview={preview.state} onRetry={preview.retry} />
      ) : (
        <div className="break-words leading-7">
          <MemoryText text={item.text} signed={isSignedText(item)} />
        </div>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <MemoryDestination destination={item.destination} {...(open ? { onOpen: open } : {})} />
        <MemoryScope environmentId={ctx.environmentId} destination={item.destination} />
        {ctx.canOperate ? (
          <span className="ms-auto flex gap-1.5">
            {item.allowedActions.includes("decline") ? (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => void actions.decide(proposal, item, "decline")}
              >
                {gt({ context: "memory proposal: do not write this item" })`Skip`}
              </Button>
            ) : null}
            {item.allowedActions.includes("accept") ? (
              <Button
                size="sm"
                disabled={busy || blind}
                onClick={() => void actions.decide(proposal, item, "accept")}
              >
                {isRuleItem(item) ? <T>Change rule</T> : <T>Save it</T>}
              </Button>
            ) : null}
          </span>
        ) : null}
      </div>
      {item.error === undefined ? null : (
        <p role="alert" className="mt-2 text-destructive text-xs">
          {gt`Not written: ${{ detail: item.error.detail }}`}
        </p>
      )}
    </div>
  );
}

function AnsweredItem(props: { readonly ctx: CardContext; readonly item: MemoryProposalItem }) {
  const gt = useGT();
  const { ctx, item } = props;
  const { proposal, actions } = ctx;
  const view = useOpenWrittenMemory(ctx.threadRef, ctx.environmentId);
  const saved = item.state === "saved";
  const busy = actions.busy(proposal, item);
  return (
    <div
      className="flex items-center gap-2 py-2 ps-3.5 pe-2 text-muted-foreground"
      data-memory-item={item.itemId}
      data-state={item.state}
    >
      {saved ? (
        <CheckIcon className="size-4 shrink-0 text-success" aria-hidden />
      ) : (
        <XIcon className="size-4 shrink-0" aria-hidden />
      )}
      <span
        className={
          saved ? "min-w-0 flex-1 truncate text-foreground" : "min-w-0 flex-1 truncate line-through"
        }
      >
        {memoryTextSummary(item)}
      </span>
      <span className="whitespace-nowrap text-xs">
        {saved
          ? gt`Written to ${{ destination: item.destination.label }}`
          : gt({ context: "memory proposal item the user skipped" })`Not saved`}
      </span>
      {item.syncState === "pending" ? (
        <span className="whitespace-nowrap text-warning text-xs">{gt`Some rule files not synced`}</span>
      ) : null}
      {item.syncState !== "pending" && item.externalFiles?.length ? (
        <span className="whitespace-nowrap text-warning text-xs">{gt`Some rule files changed elsewhere, not updated`}</span>
      ) : null}
      {saved ? (
        <Button size="sm" variant="ghost-muted" onClick={() => view(proposal, item)}>
          {gt({ context: "verb, opens where a memory was written" })`View`}
        </Button>
      ) : null}
      {ctx.canOperate && item.allowedActions.includes("undo") ? (
        <Button
          size="sm"
          variant="ghost-muted"
          disabled={busy}
          onClick={() => void actions.undo(proposal, item)}
        >
          {saved && isRuleItem(item)
            ? gt`Restore previous`
            : gt({ context: "take back a memory decision" })`Undo`}
        </Button>
      ) : null}
    </div>
  );
}

/** An item written without asking: what was written, where, and a way to take it back. */
function AutoTrace(props: { readonly ctx: CardContext; readonly item: MemoryProposalItem }) {
  const { item } = props;
  if (item.destination.kind === "pitfall" && item.tasteResult !== undefined) {
    return <PitfallReceipt ctx={props.ctx} item={item} result={item.tasteResult} />;
  }
  return <WrittenTrace ctx={props.ctx} item={item} />;
}

/** One line for what a correction did to pitfall memory; the title opens the entry. */
function PitfallReceipt(props: {
  readonly ctx: CardContext;
  readonly item: MemoryProposalItem;
  readonly result: NonNullable<MemoryProposalItem["tasteResult"]>;
}) {
  const gt = useGT();
  const { ctx, item, result } = props;
  const { proposal, actions } = ctx;
  const view = useOpenWrittenMemory(ctx.threadRef, ctx.environmentId);
  const saved = item.state === "saved";
  const busy = actions.busy(proposal, item);
  const { title } = result;
  const summary =
    result.kind === "new"
      ? gt`Pitfall memory · Added ${{ title }}`
      : result.kind === "duplicate"
        ? gt`Pitfall memory · Already saved as ${{ title }}, source added`
        : result.kind === "merge"
          ? gt`Pitfall memory · Merged into ${{ title }}`
          : gt`Pitfall memory · Superseded by ${{ title }}`;
  return (
    <div
      className="flex min-h-9 items-center gap-2 rounded-lg border bg-card py-1 ps-3 pe-2 text-sm"
      data-memory-item={item.itemId}
      data-state={item.state}
    >
      {saved ? (
        <button
          type="button"
          className="min-w-0 cursor-pointer truncate text-left text-muted-foreground hover:text-foreground hover:underline"
          onClick={() => view(proposal, { ...item, viewTarget: { id: result.entryId } })}
        >
          {summary}
        </button>
      ) : (
        <span className="min-w-0 truncate text-muted-foreground">{summary}</span>
      )}
      {saved ? null : (
        <span className="shrink-0 text-muted-foreground text-xs">
          {gt({ context: "a memory write that was taken back" })`Undone`}
        </span>
      )}
      <span className="flex-1" />
      {ctx.canOperate && item.allowedActions.includes("undo") ? (
        <Button
          size="sm"
          variant="ghost-muted"
          disabled={busy}
          onClick={() => void actions.undo(proposal, item)}
        >
          {gt({ context: "take back a memory decision" })`Undo`}
        </Button>
      ) : null}
      {ctx.canOperate && item.allowedActions.includes("redo") ? (
        <Button
          size="sm"
          variant="ghost-muted"
          disabled={busy}
          onClick={() => void actions.redo(proposal, item)}
        >
          {gt({ context: "write an undone memory again" })`Restore`}
        </Button>
      ) : null}
    </div>
  );
}

function WrittenTrace(props: { readonly ctx: CardContext; readonly item: MemoryProposalItem }) {
  const gt = useGT();
  const { ctx, item } = props;
  const { proposal, actions } = ctx;
  const view = useOpenWrittenMemory(ctx.threadRef, ctx.environmentId);
  const saved = item.state === "saved";
  const busy = actions.busy(proposal, item);
  return (
    <div
      className="rounded-lg border bg-card pt-1.5 pe-2 pb-2.5 ps-3 text-sm"
      data-memory-item={item.itemId}
      data-state={item.state}
    >
      <div className="flex min-h-7 flex-wrap items-center gap-2 text-muted-foreground">
        {saved ? (
          <CheckIcon className="size-4 shrink-0 text-success" aria-hidden />
        ) : (
          <Undo2Icon className="size-4 shrink-0" aria-hidden />
        )}
        <span>{saved ? gt`Saved to` : gt`Undone, not saved`}</span>
        <MemoryDestination destination={item.destination} />
        <MemoryScope environmentId={ctx.environmentId} destination={item.destination} />
        <span className="flex-1" />
        {saved ? (
          <Button size="sm" variant="ghost-muted" onClick={() => view(proposal, item)}>
            {gt({ context: "verb, opens where a memory was written" })`View`}
          </Button>
        ) : null}
        {ctx.canOperate && item.allowedActions.includes("undo") ? (
          <Button
            size="sm"
            variant="ghost-muted"
            disabled={busy}
            onClick={() => void actions.undo(proposal, item)}
          >
            {gt({ context: "take back a memory decision" })`Undo`}
          </Button>
        ) : null}
        {ctx.canOperate && item.allowedActions.includes("redo") ? (
          <Button
            size="sm"
            variant="ghost-muted"
            disabled={busy}
            onClick={() => void actions.redo(proposal, item)}
          >
            {gt({ context: "write an undone memory again" })`Restore`}
          </Button>
        ) : null}
      </div>
      <div
        className={
          saved
            ? "mt-0.5 break-words ps-6 leading-7"
            : "mt-0.5 break-words ps-6 text-muted-foreground leading-7 line-through"
        }
      >
        <TraceText ctx={ctx} item={item} />
      </div>
      {item.error === undefined ? null : (
        <p role="alert" className="mt-1 ps-6 text-destructive text-xs">
          {gt`Not written: ${{ detail: item.error.detail }}`}
        </p>
      )}
    </div>
  );
}

/** The trace's text; a long one is cut, and "Show all" reads the whole of it from the preview. */
function TraceText(props: { readonly ctx: CardContext; readonly item: MemoryProposalItem }) {
  const gt = useGT();
  const { ctx, item } = props;
  const [open, setOpen] = useState(false);
  const preview = useMemoryProposalPreview(
    open ? previewRefFor(ctx.environmentId, ctx.proposal, item) : null,
  );
  const text = <MemoryText text={item.text} signed={isSignedText(item)} />;
  if (!isTextTruncated(item)) return text;
  if (!open) {
    return (
      <>
        {text}
        <Button size="xs" variant="link" onClick={() => setOpen(true)}>
          {gt`Show full text`}
        </Button>
      </>
    );
  }
  const state = preview.state;
  if (state?.status === "ready") {
    const { fullText, changes } = state.data;
    return (
      <MemoryText
        text={fullText ?? changes.after}
        signed={fullText !== undefined && isSignedText(item)}
      />
    );
  }
  return (
    <>
      {text}
      {state?.status === "failed" ? (
        <Button size="xs" variant="link" onClick={preview.retry}>
          {gt({ context: "read a memory preview again" })`Try again`}
        </Button>
      ) : (
        <span className="text-muted-foreground text-xs">{gt`Loading…`}</span>
      )}
    </>
  );
}
