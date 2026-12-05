import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type EnvironmentId,
  type MemoryProposal,
  type MemoryProposalItem,
  type MemoryProposalResult,
  type ScopedThreadRef,
  type TasteScene,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import {
  BlocksIcon,
  BookOpenTextIcon,
  ChevronRightIcon,
  FileCheck2Icon,
  FolderIcon,
  GlobeIcon,
  ScrollTextIcon,
  ShieldAlertIcon,
  UserRoundIcon,
} from "lucide-react";
import { useContext, useRef, useState } from "react";

import { useRightPanelStore } from "../../rightPanelStore";
import { useProject } from "../../state/entities";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { setRulesPage } from "../../vibebossRuleReviewStore";
import { useMemoryProposalStore } from "../../vibebossMemoryProposalStore";
import { refreshMemoryDestinations } from "../../vibebossMemoryDestinationRefresh";
import { Button } from "../ui/button";
import {
  destinationIcon,
  type DiffLine,
  diffLines,
  newClientRequestId,
} from "./memoryProposal.logic";
import { TASTE_SCENE_LABELS } from "./TasteMemoryPane";

type Destination = MemoryProposalItem["destination"];

export const DESTINATION_ICONS = {
  file: FileCheck2Icon,
  skill: BlocksIcon,
  project_memory: BookOpenTextIcon,
  personal: UserRoundIcon,
  pitfall: ShieldAlertIcon,
  lead_rules: ScrollTextIcon,
} satisfies Record<ReturnType<typeof destinationIcon>, unknown>;

const isScene = (value: string): value is TasteScene => value in TASTE_SCENE_LABELS;

/** Where an item lands, as "label › section"; a pitfall's section is a category id. */
export function useDestinationSection() {
  const m = useMessages();
  return (destination: Destination) => {
    const { section } = destination;
    if (section === undefined) return null;
    return destination.kind === "pitfall" && isScene(section)
      ? m(TASTE_SCENE_LABELS[section])
      : section;
  };
}

function DestinationText(props: { readonly destination: Destination }) {
  const section = useDestinationSection()(props.destination);
  const Icon = DESTINATION_ICONS[destinationIcon(props.destination)];
  return (
    <>
      <Icon className="size-3.5 text-muted-foreground" aria-hidden />
      <span className="truncate">{props.destination.label}</span>
      {section === null ? null : (
        <>
          <span className="text-muted-foreground" aria-hidden>
            ›
          </span>
          <span className="truncate">{section}</span>
        </>
      )}
    </>
  );
}

/** The destination as a tag: with `onOpen` it opens the preview, otherwise it only names it. */
export function MemoryDestination(props: {
  readonly destination: Destination;
  readonly onOpen?: () => void;
}) {
  if (props.onOpen === undefined) {
    return (
      <span className="inline-flex min-w-0 items-center gap-1.5 text-sm">
        <DestinationText destination={props.destination} />
      </span>
    );
  }
  return (
    <Button size="xs" variant="secondary" className="min-w-0 max-w-full" onClick={props.onOpen}>
      <DestinationText destination={props.destination} />
      <ChevronRightIcon className="-ms-1 size-3.5 text-muted-foreground" aria-hidden />
    </Button>
  );
}

/** How far an item reaches: every project, or only the one it was proposed in. */
export function MemoryScope(props: {
  readonly environmentId: EnvironmentId;
  readonly destination: Destination;
}) {
  const gt = useGT();
  const { projectId } = props.destination;
  const project = useProject(
    projectId === undefined ? null : scopeProjectRef(props.environmentId, projectId),
  );
  const global = props.destination.scope === "global";
  const Icon = global ? GlobeIcon : FolderIcon;
  const title = project?.title ?? "";
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-muted-foreground text-sm">
      <Icon className="size-3.5" aria-hidden />
      {global
        ? gt`All projects`
        : title === ""
          ? gt`This project only`
          : gt`Only ${{ project: title }}`}
    </span>
  );
}

/** Removed lines in red and added lines in green, with the words that changed marked. */
export function MemoryDiff(props: { readonly lines: ReadonlyArray<DiffLine> }) {
  return (
    <div className="rounded-lg border bg-muted px-2.5 py-2 font-mono text-sm leading-7">
      {props.lines.map((line, index) => (
        <div
          // oxlint-disable-next-line react/no-array-index-key -- lines have no identity besides their place
          key={index}
          className={line.sign === "-" ? "text-destructive" : "text-success"}
          data-sign={line.sign}
        >
          {line.sign === "-" ? "− " : "+ "}
          {line.segments.map((segment, at) =>
            segment.changed ? (
              <mark
                // oxlint-disable-next-line react/no-array-index-key -- segments have no identity besides their place
                key={at}
                className="rounded-sm bg-current/18 px-0.5 text-current"
              >
                {segment.text}
              </mark>
            ) : (
              <span
                // oxlint-disable-next-line react/no-array-index-key -- segments have no identity besides their place
                key={at}
              >
                {segment.text}
              </span>
            ),
          )}
        </div>
      ))}
    </div>
  );
}

export const changeLines = (change: { readonly before: string; readonly after: string }) =>
  diffLines(change.before, change.after);

/** What to read an item's preview by, from the environment the card came from. */
export const previewRefFor = (
  environmentId: EnvironmentId,
  proposal: Pick<MemoryProposal, "threadId" | "proposalId">,
  item: Pick<MemoryProposalItem, "itemId" | "revision">,
) => ({
  environmentId,
  threadId: proposal.threadId,
  proposalId: proposal.proposalId,
  itemId: item.itemId,
  revision: item.revision,
});

/**
 * Accept, decline, undo and redo for one environment's cards. Each click carries the revision it
 * saw, and the card the server answers with is shared with the panel and the HUD at once.
 */
export function useMemoryProposalActions(environmentId: EnvironmentId) {
  const gt = useGT();
  const options = { reportFailure: false } as const;
  const resolve = useAtomCommand(vibeBossEnvironment.memoryProposalResolve, options);
  const resolveAll = useAtomCommand(vibeBossEnvironment.memoryProposalResolveAll, options);
  const undo = useAtomCommand(vibeBossEnvironment.memoryProposalUndo, options);
  const redo = useAtomCommand(vibeBossEnvironment.memoryProposalRedo, options);
  const permitted = useAtomValue(
    vibeBossEnvironment.memoryProposalResolve.permissionAtom(environmentId),
  );
  const recordAnswer = useMemoryProposalStore((state) => state.recordAnswer);
  const registry = useContext(RegistryContext);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [failure, setFailure] = useState<string | null>(null);
  // Two clicks can land before a render.
  const inFlight = useRef(new Set<string>());

  const run = async (
    key: string,
    send: () => Promise<
      | { _tag: "Success"; value: typeof MemoryProposalResult.Type }
      | { _tag: "Failure"; cause: unknown }
    >,
  ) => {
    if (inFlight.current.has(key)) return;
    inFlight.current.add(key);
    setBusy(new Set(inFlight.current));
    setFailure(null);
    const result = await send().finally(() => {
      inFlight.current.delete(key);
      setBusy(new Set(inFlight.current));
    });
    if (result._tag === "Success") {
      recordAnswer(environmentId, result.value.proposal);
      refreshMemoryDestinations(registry, environmentId, result.value);
      return;
    }
    if (isAtomCommandInterrupted(result as never)) return;
    const error = squashAtomCommandFailure(result as never);
    setFailure(error instanceof Error && error.message !== "" ? error.message : gt`Not saved`);
  };

  const ref = (proposal: MemoryProposal, item: MemoryProposalItem) => ({
    threadId: proposal.threadId,
    proposalId: proposal.proposalId,
    itemId: item.itemId,
    expectedItemRevision: item.revision,
    clientRequestId: newClientRequestId(),
  });
  const itemKey = (proposal: MemoryProposal, item: MemoryProposalItem) =>
    `${proposal.proposalId}:${item.itemId}`;

  return {
    permitted,
    failure,
    busy: (proposal: MemoryProposal, item?: MemoryProposalItem) =>
      busy.has(`${proposal.proposalId}:*`) ||
      (item !== undefined && busy.has(itemKey(proposal, item))),
    decide: (proposal: MemoryProposal, item: MemoryProposalItem, decision: "accept" | "decline") =>
      run(itemKey(proposal, item), () =>
        resolve({ environmentId, input: { ...ref(proposal, item), decision } }),
      ),
    acceptAll: (proposal: MemoryProposal) =>
      run(`${proposal.proposalId}:*`, () =>
        resolveAll({
          environmentId,
          input: {
            threadId: proposal.threadId,
            proposalId: proposal.proposalId,
            expectedProposalRevision: proposal.revision,
            clientRequestId: newClientRequestId(),
          },
        }),
      ),
    undo: (proposal: MemoryProposal, item: MemoryProposalItem) =>
      run(itemKey(proposal, item), () => undo({ environmentId, input: ref(proposal, item) })),
    redo: (proposal: MemoryProposal, item: MemoryProposalItem) =>
      run(itemKey(proposal, item), () => redo({ environmentId, input: ref(proposal, item) })),
  };
}

export type MemoryProposalActions = ReturnType<typeof useMemoryProposalActions>;

/** Opens the item's preview in the thread's right panel, without leaving the thread. */
export function openMemoryProposalPreview(
  threadRef: ScopedThreadRef,
  environmentId: EnvironmentId,
  proposal: MemoryProposal,
  item: MemoryProposalItem,
) {
  useMemoryProposalStore.getState().setPreview(`${threadRef.environmentId}:${threadRef.threadId}`, {
    environmentId,
    threadId: proposal.threadId,
    proposalId: proposal.proposalId,
    itemId: item.itemId,
  });
  useRightPanelStore.getState().open(threadRef, "memory-proposal");
}

/** "View" after an item is written: opens it where it now lives. */
export function useOpenWrittenMemory(
  threadRef: ScopedThreadRef | null,
  environmentId: EnvironmentId,
) {
  const navigate = useNavigate();
  return (proposal: MemoryProposal, item: MemoryProposalItem) => {
    const { destination } = item;
    const entry = item.viewTarget?.id;
    switch (destination.kind) {
      case "pitfall":
      case "personal":
        void navigate({
          to: "/settings/memory",
          search: {
            machine: environmentId,
            tab: destination.kind === "pitfall" ? "taste" : "personal",
            ...(entry === undefined ? {} : { entry }),
            ...(entry !== undefined && destination.kind === "pitfall" ? { fresh: true } : {}),
          },
        });
        return;
      case "lead_rules":
        // The card's environment, which may be a paired machine rather than this one.
        setRulesPage({ tab: "lead-rules" });
        void navigate({ to: "/agents", search: { machine: environmentId } });
        return;
      case "project_memory":
        if (threadRef !== null && destination.projectId !== undefined) {
          useRightPanelStore.getState().openMemory(threadRef, {
            environmentId,
            projectId: destination.projectId,
            ...(entry === undefined ? {} : { view: `file:${entry}` }),
          });
          return;
        }
        break;
      case "file":
        break;
    }
    if (threadRef !== null) openMemoryProposalPreview(threadRef, environmentId, proposal, item);
  };
}
