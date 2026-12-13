import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ThreadStructureVisibleTurnItem } from "@t3tools/client-runtime/state/models";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import * as DateTime from "effect/DateTime";
import { useEffect, useRef } from "react";

import { selectSelectedRightPanelSurface, useRightPanelStore } from "~/rightPanelStore";
import {
  DEMO_PANEL_OPEN_FRESH_MS,
  isFreshDemoPanelOpenCall,
  latestDemoPanelOpenCall,
  VIBEBOSS_DEMO_BACK_ACTION,
} from "~/vibebossDemos";
import { isOpenedDemoTab } from "./VibeBossDemoTabs";

const isDemoPanelOpenTool = (toolName: string | null) =>
  resolveT3McpToolId(toolName) === "demo_open";

/** Opens the Demo panel when an agent in this thread opens a Demo slot. */
export function useDemoPanelAutoOpen(
  threadRef: ScopedThreadRef | null,
  items: ReadonlyArray<ThreadStructureVisibleTurnItem>,
) {
  const calls = items.flatMap(({ item }) =>
    item.type === "dynamic_tool"
      ? [
          {
            id: item.id,
            toolName: item.toolName,
            status: item.status,
            completedAtMs: item.completedAt ? DateTime.toEpochMillis(item.completedAt) : null,
          },
        ]
      : [],
  );
  const latest = latestDemoPanelOpenCall(calls, isDemoPanelOpenTool);
  const latestId = latest?.id ?? null;
  const latestCompletedAtMs = latest?.completedAtMs ?? null;
  const opened = useRef(new Map<string, number>());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the call arrives in server-pushed thread items, with no user handler to open the panel from.
  useEffect(() => {
    if (threadRef === null || latestId === null) return;
    const call = {
      id: latestId,
      toolName: null,
      status: "completed",
      completedAtMs: latestCompletedAtMs,
    };
    const now = Date.now();
    if (!isFreshDemoPanelOpenCall(call, now)) return;
    for (const [key, openedAt] of opened.current) {
      if (now - openedAt > DEMO_PANEL_OPEN_FRESH_MS) opened.current.delete(key);
    }
    const key = `${scopedThreadKey(threadRef)}:${latestId}`;
    if (opened.current.has(key)) return;
    opened.current.set(key, now);
    useRightPanelStore.getState().open(threadRef, "demo");
  }, [threadRef, latestId, latestCompletedAtMs]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for Escape forwarded by the desktop app from a focused Demo page.
  useEffect(() => {
    if (threadRef === null) return;
    return window.desktopBridge?.onMenuAction((action) => {
      if (action !== VIBEBOSS_DEMO_BACK_ACTION) return;
      const store = useRightPanelStore.getState();
      const surface = selectSelectedRightPanelSurface(store.byThreadKey, threadRef);
      if (surface?.kind !== "preview" || surface.resourceId === null) return;
      if (!isOpenedDemoTab(threadRef, surface.resourceId)) return;
      store.open(threadRef, "demo");
    });
  }, [threadRef]);
}
