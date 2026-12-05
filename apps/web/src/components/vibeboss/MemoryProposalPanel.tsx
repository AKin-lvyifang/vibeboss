import type {
  EnvironmentId,
  MemoryProposal,
  MemoryProposalItem,
  MemoryProposalPreview,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";

import { useClientSettings } from "../../hooks/useSettings";
import { useEnvironmentQuery } from "../../state/query";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { useMemoryProposalPreview } from "../../vibebossMemoryProposalPreview";
import {
  type MemoryProposalTarget,
  memoryProposalKey,
  newestProposal,
  useMemoryProposalStore,
} from "../../vibebossMemoryProposalStore";
import { Button } from "../ui/button";
import { destinationIcon, isRuleItem } from "./memoryProposal.logic";
import {
  changeLines,
  DESTINATION_ICONS,
  MemoryDiff,
  useDestinationSection,
  useMemoryProposalActions,
  useOpenWrittenMemory,
} from "./MemoryProposalParts";

/**
 * VibeBoss: where a proposed memory lands, read from the environment it came from. The same
 * buttons as the card sit at the bottom, so the user can decide here without going back.
 */
export function MemoryProposalPanel(props: { readonly threadRef: ScopedThreadRef }) {
  const target = useMemoryProposalStore(
    (state) => state.previews[`${props.threadRef.environmentId}:${props.threadRef.threadId}`],
  );
  if (target === undefined) {
    return (
      <p className="p-6 text-center text-muted-foreground text-sm">
        <T>Click where a memory goes in the chat to preview it here.</T>
      </p>
    );
  }
  return (
    <TargetPreview
      key={`${target.environmentId}:${target.proposalId}:${target.itemId}`}
      threadRef={props.threadRef}
      target={target}
    />
  );
}

function TargetPreview(props: {
  readonly threadRef: ScopedThreadRef;
  readonly target: MemoryProposalTarget;
}) {
  const gt = useGT();
  const { target } = props;
  const { environmentId } = target;
  const list = useEnvironmentQuery(
    vibeBossEnvironment.memoryProposalList({
      environmentId,
      input: { threadId: target.threadId },
    }),
  );
  const answered = useMemoryProposalStore(
    (state) => state.answered[memoryProposalKey(environmentId, target.threadId, target.proposalId)],
  );
  const proposal = newestProposal(
    list.data?.find((card) => card.proposalId === target.proposalId),
    answered,
  );
  const item = proposal?.items.find((row) => row.itemId === target.itemId);
  // Read per item revision, so a click that changes the item reads its landing spot again. An item
  // the list no longer carries is still read once.
  const revision = item?.revision ?? (list.data === null ? null : -1);
  const preview = useMemoryProposalPreview(
    revision === null
      ? null
      : {
          environmentId,
          threadId: target.threadId,
          proposalId: target.proposalId,
          itemId: target.itemId,
          revision,
        },
  );
  const section = useDestinationSection();
  const data = preview.state?.status === "ready" ? preview.state.data : null;
  const previewError = preview.state?.status === "failed" ? preview.state.error : null;
  const destination = data?.destination ?? item?.destination;
  if (destination === undefined) {
    return (
      <p className="p-6 text-center text-muted-foreground text-sm">
        {previewError || list.error || gt`Loading…`}
      </p>
    );
  }
  const Icon = DESTINATION_ICONS[destinationIcon(destination)];
  const sectionLabel = section(destination);
  const pending = item?.state === "pending";
  const rule = isRuleItem({ destination });
  const error = item?.error ?? data?.error;
  return (
    <div className="flex h-full min-h-0 flex-col" data-memory-preview={target.itemId}>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <h2 className="mb-3 flex min-w-0 items-center gap-2 font-medium text-sm">
          <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="truncate">
            {sectionLabel === null ? destination.label : `${destination.label} › ${sectionLabel}`}
          </span>
        </h2>
        {data?.displayPath === undefined ? null : (
          <div className="mb-3 break-all font-mono text-muted-foreground text-xs">
            {data.displayPath}
          </div>
        )}
        {data === null ? (
          previewError === null ? (
            <p className="text-muted-foreground text-sm">{gt`Loading…`}</p>
          ) : (
            <div className="flex flex-col items-start gap-2">
              <p role="alert" className="text-destructive text-sm">
                {previewError === ""
                  ? gt`Could not read what this changes, so it cannot be saved yet.`
                  : gt`Could not read what this changes, so it cannot be saved yet: ${{
                      detail: previewError,
                    }}`}
              </p>
              <Button size="xs" variant="outline" onClick={preview.retry}>
                {gt({ context: "read a memory preview again" })`Try again`}
              </Button>
            </div>
          )
        ) : (
          <PreviewBody data={data} />
        )}
        {pending ? (
          <p className="mt-3 text-muted-foreground text-xs">
            {rule
              ? gt`Green is how it reads after the change. Not written yet.`
              : gt`Green is what will be added. Not written yet.`}
          </p>
        ) : null}
        {error === undefined ? null : (
          <p role="alert" className="mt-3 text-destructive text-xs">
            {gt`Not written: ${{ detail: error.detail }}`}
          </p>
        )}
      </div>
      {proposal === null || item === undefined ? null : (
        <PanelFooter
          threadRef={props.threadRef}
          environmentId={environmentId}
          proposal={proposal}
          item={item}
          previewReady={data !== null}
        />
      )}
    </div>
  );
}

function PreviewBody(props: { readonly data: typeof MemoryProposalPreview.Type }) {
  const gt = useGT();
  const { data } = props;
  const added = data.changes.before === "";
  return (
    <div className="flex flex-col gap-3">
      <div className="whitespace-pre-wrap break-words font-mono text-sm leading-relaxed">
        {data.context === "" ? null : <span className="text-muted-foreground">{data.context}</span>}
        {added ? (
          <span className="-ms-2.5 block border-success border-s-2 bg-success/12 ps-2 text-foreground">
            {data.changes.after}
          </span>
        ) : null}
      </div>
      {added ? null : <MemoryDiff lines={changeLines(data.changes)} />}
      {data.memberChanges === undefined ? null : (
        <div className="flex flex-col gap-1">
          <span className="text-muted-foreground text-xs">{gt`Member changes`}</span>
          <MemoryDiff lines={changeLines(data.memberChanges)} />
        </div>
      )}
    </div>
  );
}

function PanelFooter(props: {
  readonly threadRef: ScopedThreadRef;
  /** The environment the card came from; its actions go there, never to this machine. */
  readonly environmentId: EnvironmentId;
  readonly proposal: MemoryProposal;
  readonly item: MemoryProposalItem;
  /** Saving waits until the user can see what it writes. */
  readonly previewReady: boolean;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const { proposal, item } = props;
  const { environmentId } = props;
  const actions = useMemoryProposalActions(environmentId);
  const view = useOpenWrittenMemory(props.threadRef, environmentId);
  const busy = actions.busy(proposal, item);
  const allowed = (action: MemoryProposalItem["allowedActions"][number]) =>
    actions.permitted && item.allowedActions.includes(action);
  const saved = item.state === "saved";
  return (
    <div className="flex items-center gap-2 border-t px-4 py-3">
      <span className="min-w-0 flex-1 truncate text-muted-foreground text-xs">
        {actions.failure ??
          (saved
            ? item.savedAt === undefined
              ? gt`Written`
              : gt`Written · ${{ time: formatDayAwareTimestamp(item.savedAt, timestampFormat) }}`
            : item.state === "declined"
              ? gt({ context: "memory proposal item the user skipped" })`Not saved`
              : item.state === "undone"
                ? gt`Undone, not saved`
                : "")}
      </span>
      {saved && item.destination.kind !== "file" ? (
        <Button variant="outline" onClick={() => view(proposal, item)}>
          {gt`Open in place`}
        </Button>
      ) : null}
      {allowed("decline") ? (
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => void actions.decide(proposal, item, "decline")}
        >
          {gt({ context: "memory proposal: do not write this item" })`Skip`}
        </Button>
      ) : null}
      {allowed("accept") ? (
        <Button
          disabled={busy || !props.previewReady}
          onClick={() => void actions.decide(proposal, item, "accept")}
        >
          {isRuleItem(item) ? <T>Change rule</T> : <T>Save it</T>}
        </Button>
      ) : null}
      {allowed("undo") ? (
        <Button variant="outline" disabled={busy} onClick={() => void actions.undo(proposal, item)}>
          {saved && isRuleItem(item) && proposal.origin === "manual"
            ? gt`Restore previous`
            : gt({ context: "take back a memory decision" })`Undo`}
        </Button>
      ) : null}
      {allowed("redo") ? (
        <Button variant="outline" disabled={busy} onClick={() => void actions.redo(proposal, item)}>
          {gt({ context: "write an undone memory again" })`Restore`}
        </Button>
      ) : null}
    </div>
  );
}
