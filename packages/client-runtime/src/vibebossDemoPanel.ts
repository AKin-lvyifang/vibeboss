import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  demoVersionThumbnailPath,
  VIBEBOSS_DEMO_ALL_SLOTS,
  VIBEBOSS_DEMO_SLOTS,
  type DemoAdoption,
  type DemoAnnotation,
  type DemoExternalSlot,
  type DemoLayout,
  type DemoSlot,
  type SlotStatus,
  type VibeBossDemoSnapshot,
  type VibeBossDemoVersion,
} from "@t3tools/contracts/vibebossDemo";
import type { TaskCardSummary } from "@t3tools/contracts/vibebossTaskCards";

const MIN_SLOTS = VIBEBOSS_DEMO_SLOTS.length;
const MAX_SLOTS = VIBEBOSS_DEMO_ALL_SLOTS.length;
const MAX_DRAFT = Number.MAX_SAFE_INTEGER;

/** What a slot shows. Drafts of another thread also carry where they live. */
export type DemoPosition = {
  readonly versionId: string;
  readonly environmentId?: EnvironmentId;
  readonly threadId?: ThreadId;
} | null;

const samePosition = (left: DemoPosition | undefined, right: DemoPosition | undefined) =>
  left?.versionId === right?.versionId &&
  left?.environmentId === right?.environmentId &&
  left?.threadId === right?.threadId;

export const sameDemoPositions = (
  left: ReadonlyArray<DemoPosition>,
  right: ReadonlyArray<DemoPosition>,
) =>
  left.length === right.length && left.every((entry, index) => samePosition(entry, right[index]));

export const demoSlotCount = (snapshot: VibeBossDemoSnapshot, tenSlots: boolean) =>
  tenSlots ? (snapshot.slotCount ?? MIN_SLOTS) : MIN_SLOTS;

export const demoSlotStatuses = (snapshot: VibeBossDemoSnapshot): ReadonlyArray<SlotStatus> => [
  ...snapshot.slots,
  ...(snapshot.extraSlots ?? []),
];

/** Every slot in order. A slot that only shows progress has no version yet, so it reads as blank. */
export function demoPositionsOf(
  snapshot: VibeBossDemoSnapshot,
  tenSlots: boolean,
): ReadonlyArray<DemoPosition> {
  const statuses = demoSlotStatuses(snapshot);
  return VIBEBOSS_DEMO_ALL_SLOTS.slice(0, demoSlotCount(snapshot, tenSlots)).map((slot) => {
    const outside = tenSlots && snapshot.externalSlots?.find((entry) => entry.slot === slot);
    if (outside) {
      const { versionId, environmentId, threadId } = outside;
      return { versionId, environmentId, threadId };
    }
    const versionId = statuses.find((entry) => entry.slot === slot)?.versionId;
    return versionId ? { versionId } : null;
  });
}

/** The layout fields of an arrange request. */
export function demoArrangement(positions: ReadonlyArray<DemoPosition>, tenSlots: boolean) {
  const local = positions.map((entry) => (entry?.threadId ? null : (entry?.versionId ?? null)));
  const slots: DemoLayout = [local[0] ?? null, local[1] ?? null, local[2] ?? null];
  if (!tenSlots) return { slots };
  const externalSlots = positions.flatMap((entry, index): DemoExternalSlot[] =>
    entry?.threadId && entry.environmentId
      ? [
          {
            slot: (index + 1) as DemoSlot,
            environmentId: entry.environmentId,
            threadId: entry.threadId,
            versionId: entry.versionId,
          },
        ]
      : [],
  );
  return { slots, extraSlots: local.slice(MIN_SLOTS), externalSlots };
}

/** Shows a version in a slot; one already in another slot trades places with it. */
export function placeDemoPosition(
  positions: ReadonlyArray<DemoPosition>,
  position: NonNullable<DemoPosition>,
  index: number,
): ReadonlyArray<DemoPosition> {
  const from = positions.findIndex((entry) => samePosition(entry, position));
  const displaced = positions[index] ?? null;
  return positions.map((entry, at) => (at === index ? position : at === from ? displaced : entry));
}

/**
 * Puts these drafts into the first slots, in their order, and moves the others up behind them.
 * Slots that show progress keep their place, as the server ties progress to its slot.
 */
export function showDemoPositions(
  positions: ReadonlyArray<DemoPosition>,
  shown: ReadonlyArray<NonNullable<DemoPosition>>,
  inProgress: ReadonlySet<number>,
): ReadonlyArray<DemoPosition> {
  const queue = [
    ...shown,
    ...positions.filter(
      (entry) => entry !== null && !shown.some((other) => samePosition(entry, other)),
    ),
  ];
  const size = Math.max(MIN_SLOTS, ...[...inProgress].map((index) => index + 1));
  const next: DemoPosition[] = [];
  while (next.length < size || (queue.length > 0 && next.length < MAX_SLOTS)) {
    next.push(inProgress.has(next.length) ? null : (queue.shift() ?? null));
  }
  return next;
}

/** Three slots always stay; any more go away with their draft, and the rest move up. */
export const removeDemoPosition = (positions: ReadonlyArray<DemoPosition>, index: number) =>
  positions.length > MIN_SLOTS
    ? positions.filter((_, at) => at !== index)
    : positions.map((entry, at) => (at === index ? null : entry));

export const addDemoPosition = (positions: ReadonlyArray<DemoPosition>) =>
  positions.length < MAX_SLOTS ? [...positions, null] : positions;

const firstFilled = (filled: ReadonlyArray<boolean>, fallback: number) => {
  const first = filled.indexOf(true);
  return first === -1 ? fallback : first;
};

export const demoSelection = {
  /** `filled` marks slots with something to look at. */
  current: (selected: number | undefined, filled: ReadonlyArray<boolean>) =>
    selected === undefined
      ? firstFilled(filled, 0)
      : Math.max(0, Math.min(selected, filled.length - 1)),

  /** `filled` describes the slots before the removal; `shrinks` when the slot itself goes away. */
  afterRemoval({
    selected,
    removed,
    filled,
    shrinks,
  }: {
    readonly selected: number;
    readonly removed: number;
    readonly filled: ReadonlyArray<boolean>;
    readonly shrinks: boolean;
  }) {
    const left = shrinks
      ? filled.filter((_, index) => index !== removed)
      : filled.map((value, index) => value && index !== removed);
    const moved = shrinks && removed < selected ? selected - 1 : selected;
    const next = Math.min(moved, left.length - 1);
    return left[next] ? next : firstFilled(left, next);
  },
};

/** 1 to 9 pick those slots and 0 the tenth. */
export const demoIndexForKey = (key: string) =>
  /^[0-9]$/.test(key) ? (Number(key) + MAX_SLOTS - 1) % MAX_SLOTS : null;

const EDGE_TOLERANCE = 4;
/** Room for the arrow and the fade beside a slot that was scrolled into view. */
const EDGE_ROOM = 46;

interface DemoStripScroll {
  readonly scrollLeft: number;
  readonly clientWidth: number;
}

/** Which sides of the strip hold more slots. */
export const demoStripEdges = ({
  scrollLeft,
  scrollWidth,
  clientWidth,
}: DemoStripScroll & { readonly scrollWidth: number }) => ({
  left: scrollLeft > EDGE_TOLERANCE,
  right: scrollLeft < scrollWidth - clientWidth - EDGE_TOLERANCE,
});

/** Where to scroll so a slot is clear of the arrows, or null when it already is. */
export function demoStripReveal(
  { scrollLeft, clientWidth }: DemoStripScroll,
  slot: { readonly left: number; readonly width: number },
) {
  const start = Math.max(0, slot.left - EDGE_ROOM);
  if (start < scrollLeft) return start;
  if (start === scrollLeft) return null;
  const end = slot.left + slot.width + EDGE_ROOM - clientWidth;
  return end > scrollLeft ? end : null;
}

export interface DemoPage {
  readonly key: string;
  readonly seen: number;
}

/**
 * Pages that stay loaded: the one on screen and those seen last. Pages keep their place in the
 * list, since moving an iframe in the document reloads it.
 */
export function keepDemoPages(
  pages: ReadonlyArray<DemoPage>,
  key: string,
  limit: number,
): ReadonlyArray<DemoPage> {
  const latest = Math.max(0, ...pages.map((page) => page.seen));
  const known = pages.find((page) => page.key === key);
  if (known !== undefined && known.seen === latest) return pages;
  const page = { key, seen: latest + 1 };
  if (known !== undefined) return pages.map((entry) => (entry === known ? page : entry));
  if (pages.length < limit) return [...pages, page];
  const oldest = Math.min(...pages.map((entry) => entry.seen));
  return pages.map((entry) => (entry.seen === oldest ? page : entry));
}

/** Layout, versions and feedback count up separately, so a reply can be ahead in one and behind in another. */
export function mergeDemoSnapshot(
  live: VibeBossDemoSnapshot,
  reply: VibeBossDemoSnapshot,
): VibeBossDemoSnapshot {
  const newer = (key: "layoutRevision" | "libraryRevision" | "metadataRevision") =>
    (reply[key] ?? -1) > (live[key] ?? -1);
  const layout = newer("layoutRevision");
  const library = newer("libraryRevision");
  const metadata = newer("metadataRevision");
  if (!layout && !library && !metadata) return live;
  const from = layout ? reply : live;
  const { slotCount, extraSlots, externalSlots, layoutRevision } = from;
  const { libraryRevision, versionCount } = library ? reply : live;
  const { metadataRevision, adoptions, annotations } = metadata ? reply : live;
  return {
    slots: from.slots,
    ...(slotCount !== undefined && { slotCount }),
    ...(extraSlots !== undefined && { extraSlots }),
    ...(externalSlots !== undefined && { externalSlots }),
    ...(layoutRevision !== undefined && { layoutRevision }),
    ...(libraryRevision !== undefined && { libraryRevision }),
    ...(versionCount !== undefined && { versionCount }),
    ...(metadataRevision !== undefined && { metadataRevision }),
    ...(adoptions !== undefined && { adoptions }),
    ...(annotations !== undefined && { annotations }),
  };
}

/**
 * The screenshot taken when a version was handed in, or null while there is none. Most drafts look
 * the same in both themes and have no dark one.
 */
export const demoScreenshotPath = (
  threadId: string,
  versionId: string,
  version: Pick<VibeBossDemoVersion, "thumbnail" | "thumbnailPath" | "darkThumbnailPath">,
  appearance: "light" | "dark",
) =>
  version.thumbnail !== "ready"
    ? null
    : ((appearance === "dark" ? version.darkThumbnailPath : undefined) ??
      version.thumbnailPath ??
      demoVersionThumbnailPath(threadId, versionId));

/** All notes on one version, oldest first; their index is the number on the page. */
export const demoPins = (
  annotations: ReadonlyArray<DemoAnnotation> | undefined,
  versionId: string,
) =>
  (annotations ?? [])
    .filter((entry) => entry.versionId === versionId)
    .flatMap((entry) => entry.points);

/**
 * The latest choice for the task a draft belongs to. Without a task card, a choice only counts
 * while its version is still on display: a cleared panel starts over.
 */
export const demoAdoptionFor = (
  adoptions: ReadonlyArray<DemoAdoption> | undefined,
  { taskCardId }: { readonly taskCardId?: string | undefined },
  shownVersionIds: ReadonlyArray<string>,
): DemoAdoption | null =>
  adoptions?.findLast((entry) =>
    taskCardId === undefined
      ? entry.taskCardId === undefined && shownVersionIds.includes(entry.versionId)
      : entry.taskCardId === taskCardId,
  ) ?? null;

export type DemoDecision =
  | { readonly kind: "none" }
  | { readonly kind: "adopted"; readonly ship: boolean; readonly note: string }
  | {
      readonly kind: "choose";
      /** What the lead asks, when it is waiting for exactly this answer. */
      readonly question: string | null;
      readonly ship: boolean;
      /** Another draft was adopted before. */
      readonly change: boolean;
    };

export function demoDecision({
  versionId,
  adoption,
  card,
}: {
  readonly versionId: string;
  readonly adoption: DemoAdoption | null;
  readonly card: Pick<TaskCardSummary, "status" | "ask"> | null;
}): DemoDecision {
  const ask = card?.ask?.gate === "pick" || card?.ask?.gate === "ship" ? card.ask : null;
  const ship = ask?.gate === "ship";
  if (adoption?.versionId === versionId) return { kind: "adopted", ship, note: adoption.text };
  if (ask === null && (card?.status === "done" || card?.status === "dropped")) {
    return { kind: "none" };
  }
  return {
    kind: "choose",
    question: ask?.question ?? null,
    ship,
    change: adoption !== null,
  };
}

/** The lead's own name for a draft it asks about, such as "Version B". */
export const demoLabelFor = (
  card: Pick<TaskCardSummary, "ask"> | null | undefined,
  versionId: string,
) => {
  const version = card?.ask?.demoVersions?.find((entry) => entry.versionId === versionId);
  return version?.draftNumber === undefined ? (version?.label ?? null) : null;
};

/** Whether a newer version of the same draft exists. */
export const isOldDemoVersion = (
  version: Pick<VibeBossDemoVersion, "draftNumber" | "authorId" | "seq">,
  versions: ReadonlyArray<VibeBossDemoVersion>,
) =>
  versions.some(
    (other) =>
      other.draftNumber === version.draftNumber &&
      other.authorId === version.authorId &&
      other.seq > version.seq,
  );

/** The library by task, in the order the tasks were last worked on. */
export function groupDemoVersions(versions: ReadonlyArray<VibeBossDemoVersion>) {
  const groups = new Map<string | null, VibeBossDemoVersion[]>();
  for (const version of versions) {
    const key = version.taskCardId ?? null;
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [version]);
    else group.push(version);
  }
  return [...groups].map(([taskCardId, group]) => ({
    taskCardId,
    versions: group.sort(
      (left, right) =>
        (left.draftNumber ?? MAX_DRAFT) - (right.draftNumber ?? MAX_DRAFT) || right.seq - left.seq,
    ),
  }));
}
