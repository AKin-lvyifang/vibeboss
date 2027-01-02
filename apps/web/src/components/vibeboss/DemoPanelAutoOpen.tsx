import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ThreadStructureVisibleTurnItem } from "@t3tools/client-runtime/state/models";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { useEffect } from "react";

import { readLocalStorageValue, writeLocalStorageValue } from "~/hooks/useLocalStorage";
import { useRightPanelStore } from "~/rightPanelStore";
import { useQuietThreadVisibleTurnItemsValue } from "~/state/entities";
import { observeDemoActivity, SeenDemoActivity } from "~/vibebossDemos";
import { useDemoSnapshot } from "./VibeBossDemoStatuses";

function selectChildOpen(items: ReadonlyArray<ThreadStructureVisibleTurnItem>) {
  return items.findLast(
    ({ item, visibility }) =>
      visibility === "local" &&
      item.type === "dynamic_tool" &&
      item.status === "completed" &&
      resolveT3McpToolId(item.toolName) === "demo_open",
  )?.item;
}

// Delegated drafts belong to the parent. A child's own page only follows its own recent demo_open.
function ChildDemoAutoOpen({ threadRef }: { threadRef: ScopedThreadRef }) {
  const call = useQuietThreadVisibleTurnItemsValue(threadRef, selectChildOpen);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the child tool completes in the thread stream.
  useEffect(() => {
    if (!call?.completedAt || Date.now() - DateTime.toEpochMillis(call.completedAt) > 120_000)
      return;
    const key = `vibeboss:demo-child-open:${scopedThreadKey(threadRef)}`;
    if (readLocalStorageValue(key, "", Schema.String) === call.id) return;
    writeLocalStorageValue(key, call.id, "", Schema.String, { keepRejected: true });
    useRightPanelStore.getState().open(threadRef, "demo");
  }, [threadRef, call]);
  return null;
}

interface DemoPanelProps {
  readonly threadRef: ScopedThreadRef;
  readonly workspaceRoot: string | undefined;
}

function DemoActivityAutoOpen({ threadRef, workspaceRoot }: DemoPanelProps) {
  const snapshot = useDemoSnapshot(threadRef, workspaceRoot, true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- consume server-pushed reservations and submissions even when the panel is closed.
  useEffect(() => {
    if (snapshot === null) return;
    const key = `vibeboss:demo-activity:${scopedThreadKey(threadRef)}`;
    const change = observeDemoActivity(
      readLocalStorageValue(key, null, SeenDemoActivity),
      snapshot,
    );
    if (change === null) return;
    writeLocalStorageValue(key, change.seen, null, SeenDemoActivity, { keepRejected: true });
    if (change.open) useRightPanelStore.getState().open(threadRef, "demo");
  }, [threadRef, snapshot]);
  return null;
}

export function DemoPanelAutoOpen({
  threadRef,
  workspaceRoot,
  isSubagent,
}: DemoPanelProps & { readonly isSubagent: boolean }) {
  return isSubagent ? (
    <ChildDemoAutoOpen threadRef={threadRef} />
  ) : (
    <DemoActivityAutoOpen threadRef={threadRef} workspaceRoot={workspaceRoot} />
  );
}
