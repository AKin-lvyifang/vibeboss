import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  addDemoPosition,
  demoAdoptionFor,
  demoArrangement,
  demoDecision,
  demoLabelFor,
  demoPins,
  type DemoPosition,
  demoPositionsOf,
  demoScreenshotPath,
  demoSelection,
  demoSlotStatuses,
  groupDemoVersions,
  isOldDemoVersion,
  mergeDemoSnapshot,
  placeDemoPosition,
  removeDemoPosition,
  sameDemoPositions,
  showDemoPositions,
} from "@t3tools/client-runtime/vibeboss-demo-panel";
import { type EnvironmentId, type ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  type DemoSlot,
  type VibeBossDemoSnapshot,
  type VibeBossDemoVersion,
  demoPagePath,
  demoVersionPagePath,
  isDemoReady,
  type SlotStatus,
} from "@t3tools/contracts/vibebossDemo";
import { taskCardKey } from "@t3tools/client-runtime/vibeboss-task-cards";
import { isSuperAgent } from "@t3tools/contracts/vibebossSuperAgent";
import type { TaskCardSummary } from "@t3tools/contracts/vibebossTaskCards";
import { VIBEBOSS_DEMO_PAGE_PARAM } from "@t3tools/shared/vibebossDemoPage";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { FolderIcon, LayoutGrid } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { resolveAssetUrl, useAssetUrlState } from "~/assets/assetUrls";
import { ProjectFavicon } from "~/components/ProjectFavicon";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";
import { toastManager } from "~/components/ui/toast";
import { useComposerHandleContext } from "~/composerHandleContext";
import { useRenderedAppearance } from "~/hooks/useTheme";
import { useRightPanelSheetLayout } from "~/hooks/useRightPanelSheetLayout";
import { openSideThread } from "~/lib/sideChatPane";
import { randomUUID } from "~/lib/utils";
import { rightPanelHostRef, useRightPanelStore } from "~/rightPanelStore";
import { assetEnvironment } from "~/state/assets";
import { useProject } from "~/state/entities";
import { useEnvironmentHttpBaseUrl } from "~/state/environments";
import { useAtomCommand } from "~/state/use-atom-command";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";
import { vibeBossEnvironment } from "~/state/vibeboss";
import { buildThreadRouteParams } from "~/threadRoutes";
import { DemoPageFrame } from "./DemoPageStage";
import type { DemoNote } from "./DemoPageStage";
import { DemoPanelView } from "./DemoPanelView";
import type { DemoLibraryEntry, DemoLibraryGroup } from "./DemoVersionLibrary";
import { canCaptureDemo, captureDemo, uploadDemoScreenshot } from "./demoScreenshot";
import { useLiveChatTaskCards } from "./superAgent/chat/chatTaskCards";
import { useDemoThreads, useExternalDemos } from "./useExternalDemos";
import { useDemoLibrary } from "./VibeBossDemoLibrary";
import {
  showDemosBeside,
  useDemoPanelState,
  useWantedDemos,
  type WantedDemos,
} from "./VibeBossDemoPanelState";
import { useTaskCardStore } from "./taskCards/taskCardStore";
import {
  type DemoDraft,
  type DemoSource,
  DemoThumbnail,
  useDemoAgentName,
  useDemoDraftName,
} from "./VibeBossDemoSlots";

/** How long the undo offer stays after a slot change, and a receipt after sending. */
const TOAST_MS = 5000;

/** The part of a task card its drafts show. */
export type DemoTaskCard = Pick<
  TaskCardSummary,
  | "id"
  | "revision"
  | "title"
  | "size"
  | "projectId"
  | "projectTitle"
  | "status"
  | "ask"
  | "leadThreadId"
>;

const NO_CARDS: ReadonlyMap<string, DemoTaskCard> = new Map();

function DemoProjectIcon(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
}) {
  const { environmentId, projectId } = props;
  const project = useProject(projectId === null ? null : { environmentId, projectId });
  return project === null ? <FolderIcon /> : <ProjectFavicon project={project} />;
}

/** Where a draft's files are, and who hears about it. */
interface DraftHome {
  readonly ref: ScopedThreadRef;
  readonly versionId: string | null;
  readonly path: string;
  /** Changes with the file's contents. */
  readonly revision: string;
  readonly screenshot: Pick<
    VibeBossDemoVersion,
    "thumbnail" | "thumbnailPath" | "darkThumbnailPath"
  >;
  readonly authorRef: ScopedThreadRef;
  readonly card: DemoTaskCard | null;
}

function screenshotOf({ ref, versionId, screenshot }: DraftHome, appearance: "light" | "dark") {
  const path =
    versionId === null ? null : demoScreenshotPath(ref.threadId, versionId, screenshot, appearance);
  return path === null ? null : { _tag: "workspace-file" as const, threadId: ref.threadId, path };
}

function LiveDemoThumbnail(props: {
  readonly home: DraftHome | undefined;
  readonly entry: DemoLibraryEntry;
}) {
  const { home, entry } = props;
  const appearance = useRenderedAppearance();
  const state = useAssetUrlState(
    home?.ref.environmentId ?? null,
    home ? screenshotOf(home, appearance) : null,
    home?.versionId,
  );
  return (
    <DemoThumbnail
      url={state._tag === "Success" ? state.url : null}
      author={entry.author}
      title={entry.title}
    />
  );
}

/** Asks for the page along with the script that tells notes what they point at. */
function demoPageUrl(url: string) {
  const page = new URL(url, window.location.href);
  page.searchParams.set(VIBEBOSS_DEMO_PAGE_PARAM, "");
  return page.href;
}

function LiveDemoPage(props: { readonly home: DraftHome | undefined; readonly title: string }) {
  const gt = useGT();
  const { home } = props;
  const state = useAssetUrlState(
    home?.ref.environmentId ?? null,
    home ? { _tag: "workspace-file", threadId: home.ref.threadId, path: home.path } : null,
    home?.revision,
  );
  // A URL minted again, as after a reconnect, must not reload a page the user has typed in.
  const [url, setUrl] = useState<string | null>(null);
  if (url === null && state._tag === "Success") setUrl(demoPageUrl(state.url));
  if (url !== null) return <DemoPageFrame url={url} title={props.title} />;
  return home === undefined || state._tag === "Failure" ? (
    <p className="absolute inset-0 flex items-center justify-center p-6 text-center text-muted-foreground text-sm">
      {gt`This draft can't be opened right now.`}
    </p>
  ) : null;
}

const draftKeyOf = (panel: ScopedThreadRef, position: NonNullable<DemoPosition>) =>
  position.environmentId && position.threadId
    ? `${scopedThreadKey(scopeThreadRef(position.environmentId, position.threadId))}:${position.versionId}`
    : `${scopedThreadKey(panel)}:${position.versionId}`;

interface PushedSnapshot {
  readonly key: string;
  readonly snapshot: VibeBossDemoSnapshot;
}

export function LiveDemoPanel(props: Omit<DemoPanelProps, "taskCards">) {
  const live = useLiveChatTaskCards();
  const taskCards = new Map(live?.chat.entries.map(({ key, card }) => [key, card]));
  return <DemoPanel {...props} taskCards={taskCards} />;
}

interface DemoPanelProps {
  readonly threadRef: ScopedThreadRef;
  readonly workspaceRoot: string | undefined;
  readonly visible: boolean;
  /** Task cards by environment and ID. */
  readonly taskCards?: ReadonlyMap<string, DemoTaskCard>;
}

export function DemoPanel(props: DemoPanelProps) {
  const gt = useGT();
  const agentName = useDemoAgentName();
  const draftName = useDemoDraftName();
  const { threadRef, workspaceRoot, visible, taskCards = NO_CARDS } = props;
  const { environmentId, threadId } = threadRef;
  const inSuperAgent = isSuperAgent(threadRef);
  const library = useDemoLibrary(threadRef, workspaceRoot, visible);
  const { tenSlots } = library;
  const navigate = useNavigate();
  const composer = useComposerHandleContext();
  const sheetLayout = useRightPanelSheetLayout();
  const createAssetUrl = useAtomQueryRunner(assetEnvironment.createUrl, { refresh: true });
  const arrange = useAtomCommand(vibeBossEnvironment.demoArrange);
  const answer = useAtomCommand(vibeBossEnvironment.taskCards.answer);
  const adopt = useAtomCommand(vibeBossEnvironment.demoAdopt);
  const annotate = useAtomCommand(vibeBossEnvironment.demoAnnotate);
  const canArrange = useAtomValue(vibeBossEnvironment.demoArrange.permissionAtom(environmentId));
  const canSend = useAtomValue(vibeBossEnvironment.demoAdopt.permissionAtom(environmentId));
  // Sending the same thing again after a lost reply must not deliver it twice.
  const requests = useRef(new Map<string, string>());

  // A reply can land before the subscription pushes the same change.
  const key = JSON.stringify([environmentId, threadId, workspaceRoot]);
  const [pushed, setPushed] = useState<PushedSnapshot>();
  const live = library.snapshot;
  const snapshot =
    live !== null && pushed?.key === key ? mergeDemoSnapshot(live, pushed.snapshot) : live;
  const layoutRevision = library.versionCount === null ? undefined : snapshot?.layoutRevision;
  const arrangeable = canArrange && layoutRevision !== undefined;
  const positions = snapshot === null ? [] : demoPositionsOf(snapshot, tenSlots);
  const statuses = snapshot === null ? [] : demoSlotStatuses(snapshot);
  const versions = library.versions ?? [];
  const versionById = new Map(versions.map((version) => [version.id, version]));

  const wanted = useWantedDemos(threadRef);
  const external = useExternalDemos(
    visible
      ? [
          ...positions.flatMap((position) =>
            position?.environmentId && position.threadId
              ? [scopeThreadRef(position.environmentId, position.threadId)]
              : [],
          ),
          ...(wanted === null ? [] : [wanted.ref]),
        ]
      : [],
  );
  const authorRefOf = (ref: ScopedThreadRef, authorId: string | null | undefined) =>
    authorId ? scopeThreadRef(ref.environmentId, ThreadId.make(authorId)) : ref;
  const threads = useDemoThreads([
    threadRef,
    ...library.others.map(({ ref }) => ref),
    ...statuses.map((entry) => authorRefOf(threadRef, entry.authorId)),
    ...positions.flatMap((position) => {
      if (!position?.environmentId || !position.threadId) return [];
      const ref = scopeThreadRef(position.environmentId, position.threadId);
      const version = external
        .get(scopedThreadKey(ref))
        ?.versions.find(({ id }) => id === position.versionId);
      return [ref, authorRefOf(ref, version?.authorId)];
    }),
  ]);

  const homes = new Map<string, DraftHome>();
  const sourceOf = (
    ref: ScopedThreadRef,
    authorRef: ScopedThreadRef,
    card: DemoTaskCard | null,
  ): DemoSource => {
    const owner = threads[scopedThreadKey(ref)];
    const author = threads[scopedThreadKey(authorRef)];
    const projectId = card === null ? (owner ?? author)?.projectId : card.projectId;
    return {
      key: card === null ? scopedThreadKey(ref) : taskCardKey(ref.environmentId, card.id),
      title: card?.title ?? author?.title ?? owner?.title ?? gt`Demo`,
      icon: <DemoProjectIcon environmentId={ref.environmentId} projectId={projectId ?? null} />,
      size: card?.size ?? null,
    };
  };

  /** A finished version, in a slot of this panel or handed in elsewhere. */
  const versionDraft = (
    ref: ScopedThreadRef,
    from: VibeBossDemoSnapshot,
    list: ReadonlyArray<VibeBossDemoVersion>,
    versionId: string,
    details: Partial<VibeBossDemoVersion> & Pick<DemoDraft, "author">,
    position: NonNullable<DemoPosition>,
  ): DemoDraft => {
    const draftKey = draftKeyOf(threadRef, position);
    const card =
      (details.taskCardId && taskCards.get(taskCardKey(ref.environmentId, details.taskCardId))) ||
      null;
    const authorRef = authorRefOf(ref, details.authorId);
    homes.set(draftKey, {
      ref,
      versionId,
      path: demoVersionPagePath(ref.threadId, versionId),
      revision: versionId,
      screenshot: details,
      authorRef,
      card,
    });
    const { draftNumber, authorId, seq } = details;
    return {
      key: draftKey,
      author: details.author,
      title: details.title ?? null,
      draftNumber: draftNumber ?? null,
      label: demoLabelFor(card, versionId),
      seq: seq ?? null,
      old:
        draftNumber !== undefined &&
        seq !== undefined &&
        isOldDemoVersion({ draftNumber, authorId: authorId ?? null, seq }, list),
      mobile: details.mobile === true,
      pending: null,
      source: sourceOf(ref, authorRef, card),
      decision: demoDecision({
        versionId,
        card,
        adoption: demoAdoptionFor(
          from.adoptions,
          { taskCardId: details.taskCardId },
          positions.flatMap((entry) => (entry ? [entry.versionId] : [])),
        ),
      }),
      pins: demoPins(from.annotations, versionId),
      movable: arrangeable,
      removable: arrangeable,
      feedback: tenSlots && canSend,
    };
  };

  const slotDraft = (entry: SlotStatus, position: DemoPosition): DemoDraft => {
    if (position !== null && snapshot !== null) {
      const version = versionById.get(position.versionId);
      const author = { agent: entry.status.agent, agentKind: entry.status.agentKind };
      const { status: _status, slot: _slot, versionId: _versionId, ...details } = entry;
      return versionDraft(
        threadRef,
        snapshot,
        versions,
        position.versionId,
        { title: entry.status.title, ...version, ...details, author },
        position,
      );
    }
    // Work in progress, or a page on a server that keeps no versions.
    const ready = isDemoReady(entry.status);
    const authorRef = authorRefOf(threadRef, entry.authorId);
    const card =
      (entry.taskCardId && taskCards.get(taskCardKey(environmentId, entry.taskCardId))) || null;
    const draftKey = `${scopedThreadKey(threadRef)}:slot-${entry.slot}:${ready ? entry.status.version : "pending"}`;
    homes.set(draftKey, {
      ref: threadRef,
      versionId: null,
      path: demoPagePath(threadId, entry.slot),
      revision: entry.status.version,
      screenshot: {},
      authorRef,
      card,
    });
    return {
      key: draftKey,
      author: entry.status,
      title: entry.status.title,
      draftNumber: entry.draftNumber ?? null,
      label: null,
      seq: entry.seq ?? null,
      old: false,
      mobile: entry.mobile === true,
      pending: ready ? null : entry.status,
      source: sourceOf(threadRef, authorRef, card),
      decision: { kind: "none" },
      pins: [],
      movable: false,
      removable: arrangeable && tenSlots,
      feedback: false,
    };
  };

  const drafts = positions.map((position, index): DemoDraft | null => {
    if (position?.environmentId && position.threadId) {
      const ref = scopeThreadRef(position.environmentId, position.threadId);
      const demos = external.get(scopedThreadKey(ref));
      const version = demos?.versions.find(({ id }) => id === position.versionId);
      if (demos !== undefined && version !== undefined) {
        const author = { agent: version.agent, agentKind: version.agentKind };
        return versionDraft(
          ref,
          demos.snapshot,
          demos.versions,
          version.id,
          { ...version, author },
          position,
        );
      }
      return {
        key: draftKeyOf(threadRef, position),
        author: { agent: gt`Unavailable`, agentKind: "other" },
        title: null,
        draftNumber: null,
        label: null,
        seq: null,
        old: false,
        mobile: false,
        pending: null,
        source: sourceOf(ref, ref, null),
        decision: { kind: "none" },
        pins: [],
        movable: arrangeable,
        removable: arrangeable,
        feedback: false,
      };
    }
    const entry = statuses.find((candidate) => candidate.slot === index + 1);
    return entry === undefined ? null : slotDraft(entry, position);
  });

  const filled = drafts.map((draft) => draft !== null);
  const panel = useDemoPanelState(key, filled);

  const groups: ReadonlyArray<DemoLibraryGroup> | null =
    library.versions === null
      ? null
      : [{ ref: threadRef, versions: library.versions }, ...library.others].flatMap(
          ({ ref, versions: list }) =>
            groupDemoVersions(list).map((group) => {
              const card =
                (group.taskCardId &&
                  taskCards.get(taskCardKey(ref.environmentId, group.taskCardId))) ||
                null;
              return {
                source: sourceOf(ref, ref, card),
                entries: group.versions.map((version): DemoLibraryEntry => {
                  const entryKey = draftKeyOf(ref, { versionId: version.id });
                  if (!homes.has(entryKey)) {
                    homes.set(entryKey, {
                      ref,
                      versionId: version.id,
                      path: demoVersionPagePath(ref.threadId, version.id),
                      revision: version.id,
                      screenshot: version,
                      authorRef: authorRefOf(ref, version.authorId),
                      card,
                    });
                  }
                  return {
                    key: entryKey,
                    author: version,
                    title: version.title,
                    draftNumber: version.draftNumber ?? null,
                    label: demoLabelFor(card, version.id),
                    seq: version.seq,
                  };
                }),
              };
            }),
        );
  const freshCount = Math.max(0, (snapshot?.libraryRevision ?? 0) - (library.seenWhenOpened ?? 0));
  const freshKeys = new Set(
    library.open
      ? versions
          .slice(0, freshCount)
          .map((version) => draftKeyOf(threadRef, { versionId: version.id }))
          .filter((entryKey) => !drafts.some((draft) => draft?.key === entryKey))
      : [],
  );

  const showConflict = () =>
    toastManager.add({
      type: "warning",
      title: gt`The demo slots changed elsewhere. Showing the latest layout.`,
    });

  const undo = async (
    before: ReadonlyArray<DemoPosition>,
    selected: number,
    afterRevision: number | undefined,
  ) => {
    if (afterRevision === undefined) return;
    const result = await arrange({
      environmentId,
      input: {
        threadId,
        expectedLayoutRevision: afterRevision,
        ...demoArrangement(before, tenSlots),
      },
    });
    if (result._tag !== "Success") return;
    const { snapshot: applied, status } = result.value;
    flushSync(() => {
      setPushed({ key, snapshot: applied });
      if (status === "applied") panel.select(selected, before[selected] === null);
    });
    if (status === "conflict") showConflict();
  };

  const commit = async (
    next: ReadonlyArray<DemoPosition>,
    change: {
      readonly select: number;
      readonly blank?: boolean;
      readonly removedSlot?: DemoSlot;
      /** What to say, with an offer to undo unless something is gone for good. */
      readonly message: string | null;
      readonly final?: boolean;
    },
  ) => {
    if (layoutRevision === undefined) return;
    const before = positions;
    const { selected } = panel;
    if (change.removedSlot === undefined && sameDemoPositions(before, next)) return;
    const result = await arrange({
      environmentId,
      input: {
        threadId,
        expectedLayoutRevision: layoutRevision,
        ...demoArrangement(next, tenSlots),
        ...(tenSlots &&
          change.removedSlot !== undefined && {
            removedSlot: change.removedSlot,
          }),
      },
    });
    if (result._tag !== "Success") return;
    const { snapshot: applied, status } = result.value;
    // The slots and the choice among them change in one frame, or another draft would flash by.
    flushSync(() => {
      setPushed({ key, snapshot: applied });
      if (status === "applied") panel.select(change.select, change.blank);
    });
    if (status === "conflict") {
      showConflict();
      return;
    }
    if (change.message === null) return;
    const takeBack = () => void undo(before, selected, applied.layoutRevision);
    if (inSuperAgent) {
      const { notify, dismiss } = useTaskCardStore.getState();
      notify(change.message, {
        forMs: TOAST_MS,
        undo: change.final
          ? undefined
          : () => {
              dismiss();
              takeBack();
            },
      });
      return;
    }
    const toastId = toastManager.add({
      type: "success",
      title: change.message,
      timeout: TOAST_MS,
      ...(change.final
        ? {}
        : {
            actionProps: {
              children: gt({ context: "verb, reverts a slot change" })`Undo`,
              onClick: () => {
                toastManager.close(toastId);
                takeBack();
              },
            },
          }),
    });
  };

  const showWanted = ({ ref, versionIds }: WantedDemos, from: VibeBossDemoSnapshot) => {
    const isOwn = scopedThreadKey(ref) === scopedThreadKey(threadRef);
    const shown = (
      versionIds ??
      demoPositionsOf(from, tenSlots).flatMap((position) =>
        position === null || position.threadId ? [] : [position.versionId],
      )
    ).map((versionId) => (isOwn ? { versionId } : { versionId, ...ref }));
    const [first] = shown;
    if (first === undefined) return;
    const inProgress = new Set(
      drafts.flatMap((draft, index) =>
        draft !== null && positions[index] === null ? [index] : [],
      ),
    );
    const next = showDemoPositions(positions, shown, inProgress);
    const select = next.indexOf(first);
    library.close();
    if (sameDemoPositions(positions, next)) panel.select(select);
    else void commit(next, { select, message: null });
  };
  const wantedFrom =
    wanted === null ? null : (external.get(scopedThreadKey(wanted.ref))?.snapshot ?? null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a question about drafts opens this panel, which can place them only once both threads' drafts were read.
  useEffect(() => {
    if (!visible || wanted === null || snapshot === null) return;
    const mayPlace = arrangeable && tenSlots;
    if (mayPlace && wantedFrom === null) return;
    showDemosBeside(threadRef, null);
    if (mayPlace && wantedFrom !== null) showWanted(wanted, wantedFrom);
  });

  const place = (draftKey: string, index: number) => {
    const from = drafts.findIndex((draft) => draft?.key === draftKey);
    const home = homes.get(draftKey);
    const position =
      positions[from] ??
      (home?.versionId
        ? {
            versionId: home.versionId,
            ...(scopedThreadKey(home.ref) !== scopedThreadKey(threadRef) && home.ref),
          }
        : null);
    if (position === null) return;
    const slot = index + 1;
    const draft = drafts[from] ?? null;
    const version =
      position.threadId && home
        ? external
            .get(scopedThreadKey(home.ref))
            ?.versions.find(({ id }) => id === position.versionId)
        : versionById.get(position.versionId);
    const author = draft?.author ?? version;
    const seq = draft?.seq ?? version?.seq;
    const message =
      from !== -1 && from !== index && positions[index]
        ? gt`Swapped slots ${{ from: from + 1 }} and ${{ slot }}`
        : author === undefined || seq == null
          ? gt`Moved to slot ${{ slot }}`
          : gt`Slot ${{ slot }} now shows ${{ name: agentName(author) }} v${{ seq }}`;
    const libraryPick = from === -1 || library.open;
    if (libraryPick && index === panel.selected) library.close();
    void commit(placeDemoPosition(positions, position, index), {
      select: panel.selected,
      blank: drafts[panel.selected] === null && index !== panel.selected,
      message,
    });
  };

  const remove = (index: number) => {
    const slot = index + 1;
    const draft = drafts[index] ?? null;
    const next = removeDemoPosition(positions, index);
    const shrinks = next.length < positions.length;
    const kept = positions[index] !== null && !positions[index]?.threadId;
    void commit(next, {
      removedSlot: slot as DemoSlot,
      select: demoSelection.afterRemoval({
        selected: panel.selected,
        removed: index,
        filled,
        shrinks,
      }),
      message: kept
        ? gt`Took the draft out of slot ${{ slot }}. The version stays in the library.`
        : gt`Slot ${{ slot }} was removed`,
      final: draft?.pending != null,
    });
  };

  /** Runs `send` with an ID that stays the same until it gets through. */
  const once = async (content: unknown, send: (requestId: string) => Promise<boolean>) => {
    const signature = JSON.stringify(content);
    const requestId = requests.current.get(signature) ?? randomUUID();
    requests.current.set(signature, requestId);
    const sent = await send(requestId);
    if (sent) requests.current.delete(signature);
    return sent;
  };
  const showReply = (home: DraftHome, reply: VibeBossDemoSnapshot) => {
    if (scopedThreadKey(home.ref) === scopedThreadKey(threadRef)) {
      setPushed({ key, snapshot: reply });
    }
  };
  const showSent = (title: string) => {
    if (inSuperAgent) useTaskCardStore.getState().notify(title, { forMs: TOAST_MS });
    else {
      toastManager.add({
        type: "success",
        title,
        timeout: TOAST_MS,
        data: { clickThrough: true },
      });
    }
  };

  const sendAdoption = async (draft: DemoDraft, index: number, text: string) => {
    const home = homes.get(draft.key);
    if (home?.versionId == null) return false;
    const { ref, versionId } = home;
    const slot = (index + 1) as DemoSlot;
    return once(["adopt", draft.key, slot, text], async (requestId) => {
      const { card } = home;
      if (card?.ask?.gate === "ship") {
        const { ask } = card;
        const result = await answer({
          environmentId: ref.environmentId,
          input: {
            id: card.id,
            expectedRevision: card.revision,
            clientRequestId: requestId,
            askId: ask.id,
            optionId: ask.agree ?? "ship",
            ...(text && { text }),
          },
        });
        if (result._tag !== "Success") return false;
        showSent(gt`Sent to "${{ title: draft.source.title }}"`);
        return true;
      }
      const result = await adopt({
        environmentId: ref.environmentId,
        input: { threadId: ref.threadId, versionId, requestId, slot, ...(text && { text }) },
      });
      if (result._tag !== "Success") return false;
      showReply(home, result.value);
      showSent(gt`Sent to "${{ title: draft.source.title }}"`);
      return true;
    });
  };

  const pictureName = (draft: DemoDraft) =>
    `${draftName(draft)}${draft.seq === null ? "" : ` v${draft.seq}`}.png`;

  const sendAnnotation = async (
    draft: DemoDraft,
    index: number,
    note: DemoNote,
    shot: Blob | null,
  ) => {
    const home = homes.get(draft.key);
    if (home?.versionId == null) return false;
    const { ref, versionId, card } = home;
    const slot = (index + 1) as DemoSlot;
    const screenshot =
      shot && (await uploadDemoScreenshot(ref.environmentId, shot, pictureName(draft)));
    return once(["annotate", draft.key, slot, note], async (requestId) => {
      const result = await annotate({
        environmentId: ref.environmentId,
        input: {
          threadId: ref.threadId,
          versionId,
          requestId,
          slot,
          points: [note],
          ...(screenshot && { screenshot }),
        },
      });
      if (result._tag !== "Success") return false;
      showReply(home, result.value);
      showSent(
        card === null
          ? gt`Sent to the thread that made this draft`
          : gt`Sent to the ${{ project: card.projectTitle }} project lead`,
      );
      return true;
    });
  };

  const httpBaseUrl = useEnvironmentHttpBaseUrl(environmentId);
  const appearance = useRenderedAppearance();
  /** The picture from when the draft was handed in; null when it cannot be read. */
  const handedInPicture = async (draft: DemoDraft) => {
    const home = homes.get(draft.key);
    const resource = home && screenshotOf(home, appearance);
    if (!resource || httpBaseUrl === null) return null;
    const url = await createAssetUrl({
      environmentId: home.ref.environmentId,
      input: { resource },
    });
    const address =
      url._tag === "Success" ? resolveAssetUrl(httpBaseUrl, url.value.relativeUrl) : null;
    if (address === null) return null;
    try {
      const response = await fetch(address, { signal: AbortSignal.timeout(30_000) });
      return response.ok ? await response.blob() : null;
    } catch {
      return null;
    }
  };
  const addPicture = async (draft: DemoDraft, shot?: Blob | null) => {
    const failed = (description?: string) =>
      toastManager.add({
        type: "error",
        title: gt`Couldn't add the screenshot`,
        ...(description && { description }),
      });
    const image = shot === undefined ? await handedInPicture(draft) : shot;
    if (image === null) {
      failed();
      return;
    }
    const file = new File([image], pictureName(draft), { type: "image/png" });
    const added = await composer?.current?.attachFilesToThread(threadRef, [file], { focus: false });
    if (added === true) showSent(gt`Screenshot added to the message box`);
    else failed(gt`The chat isn't ready to accept input right now.`);
  };
  const capturesWindow = canCaptureDemo();
  const captureBlocked = (draft: DemoDraft) => {
    const home = homes.get(draft.key);
    if (home === undefined || home.ref.environmentId !== environmentId) {
      return gt`This draft is on another computer`;
    }
    const { thumbnail } = home.screenshot;
    return thumbnail === "ready"
      ? null
      : thumbnail === "pending"
        ? gt`The screenshot is still being taken`
        : gt`This version has no screenshot`;
  };

  const openSource = (draft: DemoDraft) => {
    const home = homes.get(draft.key);
    if (home === undefined) return;
    const lead = home.card?.leadThreadId;
    const target = lead
      ? scopeThreadRef(home.ref.environmentId, lead)
      : threads[scopedThreadKey(home.authorRef)]
        ? home.authorRef
        : home.ref;
    if (scopedThreadKey(target) === scopedThreadKey(threadRef)) {
      // Already here: on a phone the panel covers the chat.
      if (sheetLayout) useRightPanelStore.getState().close(rightPanelHostRef(threadRef));
      composer?.current?.focusAtEnd();
      return;
    }
    openSideThread({
      threadRef: target,
      panelRef: null,
      intent: "primary",
      navigate: (ref) =>
        void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) }),
    });
  };

  if (snapshot === null || workspaceRoot === undefined) return null;
  if (library.versionCount === null && drafts.every((draft) => draft === null)) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <LayoutGrid />
          </EmptyMedia>
          <EmptyTitle>{gt`No demos yet`}</EmptyTitle>
          <EmptyDescription>{gt`Demos show here as agents hand them in.`}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  return (
    <DemoPanelView
      // Pages, notes being written and drags belong to one thread's panel.
      key={key}
      drafts={drafts}
      selected={panel.selected}
      onSelect={panel.select}
      arrangeable={arrangeable}
      canAdd={arrangeable && tenSlots}
      onAdd={() =>
        void commit(addDemoPosition(positions), {
          select: positions.length,
          blank: true,
          message: null,
        })
      }
      onRemove={remove}
      onPlace={place}
      library={
        library.versionCount === null
          ? null
          : { open: library.open, groups, freshKeys, onClose: library.close }
      }
      running={visible}
      renderPage={(draft) => (
        <LiveDemoPage home={homes.get(draft.key)} title={draft.title ?? draftName(draft)} />
      )}
      renderThumbnail={(entry) => (
        <LiveDemoThumbnail key={entry.key} home={homes.get(entry.key)} entry={entry} />
      )}
      onOpenSource={openSource}
      captureBlocked={capturesWindow ? undefined : captureBlocked}
      onCapture={composer === null ? undefined : (draft, shot) => void addPicture(draft, shot)}
      capture={capturesWindow ? captureDemo : undefined}
      note={panel.note}
      onNoteChange={panel.setNote}
      onAdopt={sendAdoption}
      onAnnotate={sendAnnotation}
    />
  );
}
