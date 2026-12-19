import { useAtomValue } from "@effect/atom-react";
import {
  demoPagePath,
  demoVersionPagePath,
  isDemoReady,
  VIBEBOSS_DEMO_SLOTS,
  type DemoLayout,
  type DemoSlot,
  type ScopedThreadRef,
  type SlotStatus,
  type VibeBossDemoSnapshot,
  type VibeBossDemoVersion,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { LayoutGrid } from "lucide-react";
import { type DragEvent, type KeyboardEvent, useRef, useState } from "react";

import { useAssetUrlState } from "~/assets/assetUrls";
import { openFileInPreview } from "~/browser/openFileInPreview";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";
import { toastManager } from "~/components/ui/toast";
import { useSurfaceVisible } from "~/lib/vibebossSurfaceVisibility";
import { readThreadPreviewState } from "~/previewStateStore";
import { rightPanelHostRef, useRightPanelStore } from "~/rightPanelStore";
import { assetEnvironment } from "~/state/assets";
import { useEnvironmentHttpBaseUrl } from "~/state/environments";
import { previewEnvironment } from "~/state/preview";
import { useAtomCommand } from "~/state/use-atom-command";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";
import { vibeBossEnvironment } from "~/state/vibeboss";
import { clearDemoSlot, demoLayoutOf, placeDemoVersion, sameDemoLayout } from "~/vibebossDemos";
import { useDemoLibrary } from "./VibeBossDemoLibrary";
import { type DemoTabTarget, demoTabFor, rememberDemoTab } from "./VibeBossDemoTabs";
import {
  type DemoDropTargetProps,
  DemoLibraryList,
  DemoSlotCard,
  DemoThumbnail,
  useDemoAgentName,
} from "./VibeBossDemoSlots";

/** How long the undo offer stays after a slot change. */
const ARRANGE_TOAST_MS = 5000;

/** A version or slot being dragged, held outside React so a drag never re-renders its source. */
interface DemoDrag {
  readonly versionId: string;
  readonly from: DemoSlot | null;
}

/** A page's thumbnail, loaded only while `shown`. */
function DemoPageThumbnail(props: {
  readonly threadRef: ScopedThreadRef;
  readonly path: string | null;
  readonly revision: string;
  readonly shown: boolean;
}) {
  const { threadRef, path, shown } = props;
  const thumbnail = useAssetUrlState(
    threadRef.environmentId,
    shown && path !== null ? { _tag: "workspace-file", threadId: threadRef.threadId, path } : null,
    props.revision,
  );
  return shown && thumbnail._tag === "Success" ? (
    <DemoThumbnail key={thumbnail.url} url={thumbnail.url} />
  ) : null;
}

/** Where a slot's page lives: its version, or the slot folder on servers without versions. */
const slotTarget = (entry: SlotStatus): DemoTabTarget =>
  entry.versionId
    ? { kind: "version", versionId: entry.versionId }
    : { kind: "slot", slot: entry.slot };

const targetPath = (threadRef: ScopedThreadRef, workspaceRoot: string, target: DemoTabTarget) =>
  `${workspaceRoot}/${
    target.kind === "version"
      ? demoVersionPagePath(threadRef.threadId, target.versionId)
      : demoPagePath(threadRef.threadId, target.slot)
  }`;

interface PushedSnapshot {
  readonly key: string;
  readonly snapshot: VibeBossDemoSnapshot;
}

export function DemoPanel(props: {
  readonly threadRef: ScopedThreadRef;
  readonly workspaceRoot: string | undefined;
  readonly visible: boolean;
}) {
  const gt = useGT();
  const agentName = useDemoAgentName();
  const { threadRef, workspaceRoot } = props;
  const { environmentId, threadId } = threadRef;
  const surface = useRef<HTMLDivElement>(null);
  const visible = useSurfaceVisible(surface) && props.visible;
  const library = useDemoLibrary(threadRef, workspaceRoot, visible);
  const httpBaseUrl = useEnvironmentHttpBaseUrl(environmentId);
  const createAssetUrl = useAtomQueryRunner(assetEnvironment.createUrl, { refresh: true });
  const openPreview = useAtomCommand(previewEnvironment.open);
  const closePreview = useAtomCommand(previewEnvironment.close, { reportFailure: false });
  const arrange = useAtomCommand(vibeBossEnvironment.demoArrange);
  const canArrange = useAtomValue(vibeBossEnvironment.demoArrange.permissionAtom(environmentId));

  // An arrange reply can land before the subscription pushes the same layout.
  const key = JSON.stringify([environmentId, threadId, workspaceRoot]);
  const [pushed, setPushed] = useState<PushedSnapshot>();
  const live = library.snapshot;
  const snapshot =
    pushed?.key === key &&
    live !== null &&
    (pushed.snapshot.layoutRevision ?? -1) > (live.layoutRevision ?? -1)
      ? { ...live, slots: pushed.snapshot.slots, layoutRevision: pushed.snapshot.layoutRevision }
      : live;
  const statuses = snapshot?.slots ?? null;
  const layoutRevision = library.versionCount === null ? undefined : snapshot?.layoutRevision;
  const arrangeable = canArrange && layoutRevision !== undefined;
  const layout = demoLayoutOf(statuses ?? []);
  const versionById = new Map(library.versions?.map((version) => [version.id, version]));

  const drag = useRef<DemoDrag | null>(null);
  const [over, setOver] = useState<DemoSlot | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);

  const openTarget = async (target: DemoTabTarget, version: string) => {
    if (workspaceRoot === undefined || httpBaseUrl === null) return;
    const hostRef = rightPanelHostRef(threadRef);
    const previous = demoTabFor(threadRef, workspaceRoot, target);
    const sessions = readThreadPreviewState(hostRef).sessions;
    if (previous && sessions[previous.tabId]) {
      if (previous.version === version) {
        useRightPanelStore.getState().openBrowser(hostRef, previous.tabId);
        return;
      }
      await closePreview({
        environmentId: hostRef.environmentId,
        input: { threadId: hostRef.threadId, tabId: previous.tabId },
      });
    }
    const opened = { tabId: null as string | null };
    const result = await openFileInPreview({
      threadRef,
      filePath: targetPath(threadRef, workspaceRoot, target),
      workspaceRoot,
      httpBaseUrl,
      createAssetUrl,
      openPreview: async (input) => {
        const reply = await openPreview(input);
        if (reply._tag === "Success") opened.tabId = reply.value.tabId;
        return reply;
      },
    });
    if (result._tag === "Success" && opened.tabId !== null) {
      rememberDemoTab(threadRef, hostRef, workspaceRoot, target, {
        tabId: opened.tabId,
        version,
      });
    }
  };

  const openDemo = (entry: SlotStatus) => {
    if (!isDemoReady(entry.status)) return;
    void openTarget(slotTarget(entry), entry.versionId ?? entry.status.version);
  };

  const openVersion = (version: VibeBossDemoVersion) =>
    void openTarget({ kind: "version", versionId: version.id }, version.id);

  const showConflict = () =>
    toastManager.add({
      type: "warning",
      title: gt`The demo slots changed elsewhere. Showing the latest layout.`,
    });

  const commit = async (next: DemoLayout, message: string) => {
    if (layoutRevision === undefined || sameDemoLayout(layout, next)) return;
    const before = layout;
    const result = await arrange({
      environmentId,
      input: { threadId, expectedLayoutRevision: layoutRevision, slots: next },
    });
    if (result._tag !== "Success") return;
    const { snapshot: applied, status } = result.value;
    setPushed({ key, snapshot: applied });
    if (status === "conflict") {
      showConflict();
      return;
    }
    const toastId = toastManager.add({
      type: "success",
      title: message,
      timeout: ARRANGE_TOAST_MS,
      actionProps: {
        children: gt({ context: "verb, reverts a slot change" })`Undo`,
        onClick: () => {
          toastManager.close(toastId);
          void undo(before, applied.layoutRevision);
        },
      },
    });
  };

  const undo = async (before: DemoLayout, afterRevision: number | undefined) => {
    if (afterRevision === undefined) return;
    const result = await arrange({
      environmentId,
      input: { threadId, expectedLayoutRevision: afterRevision, slots: before },
    });
    if (result._tag !== "Success") return;
    setPushed({ key, snapshot: result.value.snapshot });
    if (result.value.status === "conflict") showConflict();
  };

  const versionLabel = (versionId: string) => {
    const version =
      versionById.get(versionId) ?? statuses?.find((entry) => entry.versionId === versionId);
    if (version === undefined) return null;
    const author = "status" in version ? version.status : version;
    return { name: agentName(author), seq: version.seq ?? 0 };
  };

  const place = (versionId: string, slot: DemoSlot) => {
    const from = layout.indexOf(versionId);
    const displaced = layout[slot - 1];
    const label = versionLabel(versionId);
    const message =
      from !== -1 && from !== slot - 1 && displaced
        ? gt`Swapped slots ${{ from: from + 1 }} and ${{ slot }}`
        : label === null
          ? gt`Moved to slot ${{ slot }}`
          : gt`Slot ${{ slot }} now shows ${{ name: label.name }} v${{ seq: label.seq }}`;
    void commit(placeDemoVersion(layout, versionId, slot), message);
  };

  const clear = (slot: DemoSlot) =>
    void commit(
      clearDemoSlot(layout, slot),
      gt`Cleared slot ${{ slot }}. The version stays in the library.`,
    );

  const startDrag = (event: DragEvent<HTMLElement>, versionId: string, from: DemoSlot | null) => {
    drag.current = { versionId, from };
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", versionId);
    // Fade the source after the browser has captured its drag image.
    setTimeout(() => setDraggingId(drag.current?.versionId ?? null), 0);
  };

  const endDrag = () => {
    drag.current = null;
    setDraggingId(null);
    setOver(null);
  };

  const dropTarget = (slot: DemoSlot): DemoDropTargetProps | undefined =>
    arrangeable
      ? {
          onDragOver: (event) => {
            if (drag.current === null) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
            if (over !== slot) setOver(slot);
          },
          onDragLeave: (event) => {
            const next = event.relatedTarget;
            if (next instanceof Node && event.currentTarget.contains(next)) return;
            if (over === slot) setOver(null);
          },
          onDrop: (event) => {
            const dragged = drag.current;
            if (dragged === null) return;
            event.preventDefault();
            endDrag();
            if (dragged.from !== slot) place(dragged.versionId, slot);
          },
        }
      : undefined;

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.target instanceof HTMLElement && event.target.closest("[data-demo-library]")) return;
    const entry = statuses?.find((candidate) => String(candidate.slot) === event.key);
    if (!entry) return;
    event.preventDefault();
    openDemo(entry);
  };

  const showEmptySlots = arrangeable && (library.versionCount ?? 0) > 0;
  const libraryOpen = library.open && workspaceRoot !== undefined;
  const slotCards = (compact: boolean) =>
    workspaceRoot === undefined || statuses === null
      ? null
      : VIBEBOSS_DEMO_SLOTS.map((slot) => {
          const entry = statuses.find((candidate) => candidate.slot === slot);
          if (entry === undefined && !showEmptySlots) return null;
          return (
            <DemoSlotCard
              key={`${key}:${slot}`}
              slot={slot}
              entry={entry}
              thumbnail={
                entry === undefined ? null : (
                  <DemoPageThumbnail
                    threadRef={threadRef}
                    path={targetPath(threadRef, workspaceRoot, slotTarget(entry))}
                    revision={entry.versionId ?? entry.status.version}
                    shown={visible}
                  />
                )
              }
              compact={compact}
              over={over === slot}
              dragging={entry?.versionId != null && draggingId === entry.versionId}
              arrangeable={arrangeable}
              drop={dropTarget(slot)}
              onDragStart={(event, dragged) =>
                dragged.versionId && startDrag(event, dragged.versionId, dragged.slot)
              }
              onDragEnd={endDrag}
              onOpen={openDemo}
              onClear={clear}
            />
          );
        });

  return (
    <div ref={surface} className="flex h-full min-h-0 flex-col" onKeyDown={onKeyDown}>
      {workspaceRoot === undefined || statuses === null ? null : libraryOpen ? (
        <>
          <div className="flex h-37.5 shrink-0 gap-2 p-2 pb-1">{slotCards(true)}</div>
          <div data-demo-library="" className="flex min-h-0 flex-1 flex-col">
            <DemoLibraryList
              versions={library.versions}
              layout={layout}
              freshCount={Math.max(
                0,
                (snapshot?.libraryRevision ?? 0) - (library.seenWhenOpened ?? 0),
              )}
              visible={visible}
              renderThumbnail={(version, shown) => (
                <DemoPageThumbnail
                  threadRef={threadRef}
                  path={targetPath(threadRef, workspaceRoot, {
                    kind: "version",
                    versionId: version.id,
                  })}
                  revision={version.id}
                  shown={shown}
                />
              )}
              arrangeable={arrangeable}
              draggingId={draggingId}
              onDragStart={(event, version) => startDrag(event, version.id, null)}
              onDragEnd={endDrag}
              onOpen={openVersion}
              onPlace={(version, slot) => place(version.id, slot)}
            />
          </div>
        </>
      ) : statuses.length === 0 && !showEmptySlots ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <LayoutGrid />
            </EmptyMedia>
            <EmptyTitle>{gt`No demos yet`}</EmptyTitle>
            <EmptyDescription>{gt`Demos show here as agents hand them in.`}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="flex h-full min-h-0 flex-col gap-2 p-2">{slotCards(false)}</div>
      )}
    </div>
  );
}
