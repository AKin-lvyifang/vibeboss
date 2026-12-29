import {
  isDemoReady,
  type DemoLayout,
  type DemoSlot,
  type DemoStatus,
  type SlotStatus,
  type VibeBossDemoSnapshot,
} from "@t3tools/contracts/vibebossDemo";
import * as Schema from "effect/Schema";

/** Sent by the desktop app when Escape goes unhandled in a browser page. */
export const VIBEBOSS_DEMO_BACK_ACTION = "vibeboss.demo.back";

const isDemoSettled = (status: DemoStatus) => status.failed || isDemoReady(status);

/** Polls fast while a demo is still being written, slowly once every demo is ready. */
export const demoPollInterval = (statuses: ReadonlyArray<DemoStatus>) =>
  statuses.length > 0 && statuses.every(isDemoSettled) ? 5000 : 1500;

export const SeenDemoActivity = Schema.NullOr(
  Schema.Struct({ libraryRevision: Schema.Int, draftIds: Schema.Array(Schema.String) }),
);

function demoDraftId({ versionId, status }: SlotStatus) {
  if (versionId !== null || isDemoSettled(status)) return null;
  // DemoLibrary.snapshot appends these two fields to the draft ID, which can itself contain colons.
  const suffix = `:${status.progress}:${status.waiting}`;
  return status.version.endsWith(suffix) ? status.version.slice(0, -suffix.length) : null;
}

export function observeDemoActivity(
  seen: typeof SeenDemoActivity.Type,
  { libraryRevision, slots }: VibeBossDemoSnapshot,
) {
  if (libraryRevision === undefined) return null;
  const draftIds = slots.map(demoDraftId).filter((id) => id !== null);
  // The first snapshot (including an empty panel) and a replaced library establish a baseline.
  if (seen === null || libraryRevision < seen.libraryRevision) {
    return { seen: { libraryRevision, draftIds }, open: false };
  }
  const added = draftIds.filter((id) => !seen.draftIds.includes(id));
  if (libraryRevision === seen.libraryRevision && added.length === 0) return null;
  return { seen: { libraryRevision, draftIds: [...seen.draftIds, ...added] }, open: true };
}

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
