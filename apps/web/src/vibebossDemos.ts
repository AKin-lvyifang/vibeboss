import { demoSlotStatuses } from "@t3tools/client-runtime/vibeboss-demo-panel";
import {
  isDemoReady,
  type DemoStatus,
  type SlotStatus,
  type VibeBossDemoSnapshot,
} from "@t3tools/contracts/vibebossDemo";
import * as Schema from "effect/Schema";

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
  snapshot: VibeBossDemoSnapshot,
) {
  const { libraryRevision } = snapshot;
  if (libraryRevision === undefined) return null;
  const draftIds = demoSlotStatuses(snapshot)
    .map(demoDraftId)
    .filter((id) => id !== null);
  // The first snapshot (including an empty panel) and a replaced library establish a baseline.
  if (seen === null || libraryRevision < seen.libraryRevision) {
    return { seen: { libraryRevision, draftIds }, open: false };
  }
  const added = draftIds.filter((id) => !seen.draftIds.includes(id));
  if (libraryRevision === seen.libraryRevision && added.length === 0) return null;
  return { seen: { libraryRevision, draftIds: [...seen.draftIds, ...added] }, open: true };
}

/**
 * Whether the library holds a version the user has not seen in it yet: the newest
 * `libraryRevision - seenRevision` versions, minus those a slot already shows.
 */
export function hasUnseenDemoVersion(
  versions: ReadonlyArray<{ readonly id: string }>,
  libraryRevision: number,
  seenRevision: number,
  shown: ReadonlyArray<string | null>,
) {
  const unseen = Math.max(0, libraryRevision - seenRevision);
  return versions.slice(0, unseen).some((version) => !shown.includes(version.id));
}
