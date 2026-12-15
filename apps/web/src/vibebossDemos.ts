import {
  isDemoReady,
  type DemoLayout,
  type DemoSlot,
  type DemoStatus,
  type SlotStatus,
} from "@t3tools/contracts";

/** Sent by the desktop app when Escape goes unhandled in a browser page. */
export const VIBEBOSS_DEMO_BACK_ACTION = "vibeboss.demo.back";

const isDemoSettled = (status: DemoStatus) => status.failed || isDemoReady(status);

/** Polls fast while a demo is still being written, slowly once every demo is ready. */
export const demoPollInterval = (statuses: ReadonlyArray<DemoStatus>) =>
  statuses.length > 0 && statuses.every(isDemoSettled) ? 5000 : 1500;

/** An agent's `demo_open` call: the app opens the Demo panel when a new one finishes. */
export interface DemoPanelOpenCall {
  readonly id: string;
  readonly toolName: string | null;
  readonly status: string;
  readonly completedAtMs: number | null;
}

/** Calls older than this are history from before the thread was opened, not a request now. */
export const DEMO_PANEL_OPEN_FRESH_MS = 2 * 60 * 1000;

export function latestDemoPanelOpenCall(
  calls: ReadonlyArray<DemoPanelOpenCall>,
  isDemoPanelOpenTool: (toolName: string | null) => boolean,
): DemoPanelOpenCall | null {
  for (let index = calls.length - 1; index >= 0; index -= 1) {
    const call = calls[index];
    if (call && call.status === "completed" && isDemoPanelOpenTool(call.toolName)) return call;
  }
  return null;
}

export const isFreshDemoPanelOpenCall = (call: DemoPanelOpenCall, nowMs: number) =>
  call.completedAtMs !== null && nowMs - call.completedAtMs <= DEMO_PANEL_OPEN_FRESH_MS;

/** The three slot positions as the arrange command takes them; progress-only slots count as empty. */
export const demoLayoutOf = (slots: ReadonlyArray<SlotStatus>): DemoLayout => [
  slots.find((entry) => entry.slot === 1)?.versionId ?? null,
  slots.find((entry) => entry.slot === 2)?.versionId ?? null,
  slots.find((entry) => entry.slot === 3)?.versionId ?? null,
];

const withPosition = (layout: DemoLayout, slot: DemoSlot, value: string | null): DemoLayout => [
  slot === 1 ? value : layout[0],
  slot === 2 ? value : layout[1],
  slot === 3 ? value : layout[2],
];

/** Shows a version in a slot; a version already in another slot trades places with it. */
export function placeDemoVersion(
  layout: DemoLayout,
  versionId: string,
  slot: DemoSlot,
): DemoLayout {
  const from = layout.indexOf(versionId);
  const displaced = layout[slot - 1] ?? null;
  const placed = withPosition(layout, slot, versionId);
  return from === -1 || from === slot - 1
    ? placed
    : withPosition(placed, (from + 1) as DemoSlot, displaced);
}

export const clearDemoSlot = (layout: DemoLayout, slot: DemoSlot) =>
  withPosition(layout, slot, null);

export const sameDemoLayout = (left: DemoLayout, right: DemoLayout) =>
  left.every((versionId, index) => versionId === right[index]);

/**
 * Whether the library holds a version the user has not seen in it yet: the newest
 * `libraryRevision - seenRevision` versions, minus those a slot already shows.
 */
export function hasUnseenDemoVersion(
  versions: ReadonlyArray<{ readonly id: string }>,
  libraryRevision: number,
  seenRevision: number,
  layout: DemoLayout,
) {
  const unseen = Math.max(0, libraryRevision - seenRevision);
  return versions.slice(0, unseen).some((version) => !layout.includes(version.id));
}
