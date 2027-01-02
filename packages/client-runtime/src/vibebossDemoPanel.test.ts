import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  parseDemoStatus,
  type DemoAdoption,
  type VibeBossDemoSnapshot,
  type VibeBossDemoVersion,
} from "@t3tools/contracts/vibebossDemo";
import type { TaskCardAsk } from "@t3tools/contracts/vibebossTaskCards";
import { expect, it } from "vite-plus/test";

import {
  addDemoPosition,
  demoAdoptionFor,
  demoArrangement,
  demoDecision,
  demoIndexForKey,
  demoLabelFor,
  demoPins,
  demoPositionsOf,
  demoScreenshotPath,
  demoSelection,
  demoStripEdges,
  demoStripReveal,
  groupDemoVersions,
  keepDemoPages,
  mergeDemoSnapshot,
  placeDemoPosition,
  removeDemoPosition,
  sameDemoPositions,
  showDemoPositions,
} from "./vibebossDemoPanel.ts";

const id = (letter: string) => `00000000-0000-4000-8000-00000000000${letter}`;
const [A, B, C, D, E] = ["a", "b", "c", "d", "e"].map(id) as [
  string,
  string,
  string,
  string,
  string,
];
const local = (versionId: string) => ({ versionId });
const outside = {
  versionId: E,
  environmentId: EnvironmentId.make("other"),
  threadId: ThreadId.make("other-thread"),
};
const status = parseDemoStatus('{"agent":"codex","progress":100}')!;
const adoption = (versionId: string, extra: Partial<DemoAdoption> = {}): DemoAdoption => ({
  versionId,
  requestId: `adopt-${versionId}`,
  slot: 1,
  text: "",
  adoptedAt: "2027-01-01T00:00:00.000Z",
  rejectedVersionIds: [],
  ...extra,
});

it("reads ten positions, keeps blanks and falls back to three on older servers", () => {
  const snapshot: VibeBossDemoSnapshot = {
    slots: [
      { slot: 1, status, versionId: A },
      { slot: 2, status: { ...status, progress: 40 }, versionId: null },
    ],
    slotCount: 6,
    extraSlots: [{ slot: 5, status, versionId: B }],
    externalSlots: [{ slot: 4, ...outside }],
  };
  const positions = demoPositionsOf(snapshot, true);
  expect(positions).toEqual([local(A), null, null, outside, local(B), null]);
  expect(demoPositionsOf(snapshot, false)).toEqual([local(A), null, null]);
  expect(demoPositionsOf({ slots: [] }, true)).toHaveLength(3);
  expect(demoArrangement(positions, true)).toEqual({
    slots: [A, null, null],
    extraSlots: [null, B, null],
    externalSlots: [{ slot: 4, ...outside }],
  });
  // An older server rejects nothing it does not know, but must never be told about more slots.
  expect(demoArrangement([local(A), null, null], false)).toEqual({ slots: [A, null, null] });
});

it("places a version once, trading places with the slot it came from", () => {
  const positions = [local(A), local(B), null, outside];
  expect(placeDemoPosition(positions, local(C), 2)).toEqual([
    local(A),
    local(B),
    local(C),
    outside,
  ]);
  expect(placeDemoPosition(positions, local(B), 0)).toEqual([local(B), local(A), null, outside]);
  expect(placeDemoPosition(positions, outside, 0)).toEqual([outside, local(B), null, local(A)]);
  // The same version id in another thread is another draft.
  expect(placeDemoPosition(positions, { ...outside, versionId: A }, 2)[0]).toEqual(local(A));
  expect(sameDemoPositions(positions, placeDemoPosition(positions, local(A), 0))).toBe(true);
});

it("shows the drafts of a question first and keeps the others and what is being made", () => {
  const blank = [null, null, null];
  expect(showDemoPositions(blank, [outside], new Set())).toEqual([outside, null, null]);
  const positions = [local(A), null, local(B), outside];
  expect(showDemoPositions(positions, [outside, local(C)], new Set([1]))).toEqual([
    outside,
    null,
    local(C),
    local(A),
    local(B),
  ]);
  const ten = Array.from({ length: 10 }, (_, index) => local(`v${index}`));
  expect(showDemoPositions(ten, [outside], new Set())).toEqual([outside, ...ten.slice(0, 9)]);
});

it("empties one of three slots, but takes a fourth away and closes the gap", () => {
  expect(removeDemoPosition([local(A), local(B), local(C)], 1)).toEqual([local(A), null, local(C)]);
  expect(removeDemoPosition([local(A), local(B), local(C), null, local(D)], 1)).toEqual([
    local(A),
    local(C),
    null,
    local(D),
  ]);
  const ten = Array.from({ length: 10 }, () => null);
  expect(addDemoPosition(ten)).toHaveLength(10);
  expect(addDemoPosition(ten.slice(1))).toHaveLength(10);
});

it("keeps looking at the same draft after a removal, or moves to the first one left", () => {
  const filled = [true, true, true, false];
  expect(demoSelection.afterRemoval({ selected: 2, removed: 0, filled, shrinks: true })).toBe(1);
  expect(demoSelection.afterRemoval({ selected: 0, removed: 2, filled, shrinks: true })).toBe(0);
  expect(
    demoSelection.afterRemoval({
      selected: 0,
      removed: 0,
      filled: [true, true, false],
      shrinks: false,
    }),
  ).toBe(1);
  expect(
    demoSelection.afterRemoval({
      selected: 1,
      removed: 1,
      filled: [false, true, false],
      shrinks: false,
    }),
  ).toBe(1);
  expect(demoSelection.current(undefined, [false, true, true])).toBe(1);
  expect(demoSelection.current(undefined, [false, false, false])).toBe(0);
  expect(demoSelection.current(7, [true, false, false])).toBe(2);
});

it("maps 1 to 9 and 0 to slots", () => {
  expect(demoIndexForKey("1")).toBe(0);
  expect(demoIndexForKey("9")).toBe(8);
  expect(demoIndexForKey("0")).toBe(9);
  expect(demoIndexForKey("a")).toBeNull();
  expect(demoIndexForKey("10")).toBeNull();
});

it("shows an arrow only on the side with more to see", () => {
  expect(demoStripEdges({ scrollLeft: 0, scrollWidth: 576, clientWidth: 576 })).toEqual({
    left: false,
    right: false,
  });
  expect(demoStripEdges({ scrollLeft: 4, scrollWidth: 1416, clientWidth: 576 })).toEqual({
    left: false,
    right: true,
  });
  expect(demoStripEdges({ scrollLeft: 300, scrollWidth: 1416, clientWidth: 576 })).toEqual({
    left: true,
    right: true,
  });
  expect(demoStripEdges({ scrollLeft: 837, scrollWidth: 1416, clientWidth: 576 })).toEqual({
    left: true,
    right: false,
  });
});

it("scrolls a hidden slot into view and leaves a visible one alone", () => {
  const strip = { scrollLeft: 0, clientWidth: 576 };
  expect(demoStripReveal(strip, { left: 12, width: 132 })).toBeNull();
  expect(demoStripReveal(strip, { left: 572, width: 132 })).toBe(174);
  expect(demoStripReveal({ ...strip, scrollLeft: 460 }, { left: 292, width: 132 })).toBe(246);
});

it("never moves a kept page, and drops the one seen longest ago", () => {
  let pages = keepDemoPages([], "one", 3);
  pages = keepDemoPages(pages, "two", 3);
  pages = keepDemoPages(pages, "three", 3);
  pages = keepDemoPages(pages, "one", 3);
  expect(pages.map((page) => page.key)).toEqual(["one", "two", "three"]);
  pages = keepDemoPages(pages, "four", 3);
  expect(pages.map((page) => page.key)).toEqual(["one", "four", "three"]);
  expect(keepDemoPages(pages, "four", 3)).toBe(pages);
});

it("takes each half of a reply only when it is newer than the stream", () => {
  const live: VibeBossDemoSnapshot = {
    slots: [],
    slotCount: 3,
    layoutRevision: 4,
    libraryRevision: 2,
    metadataRevision: 5,
    adoptions: [adoption(A)],
  };
  const reply: VibeBossDemoSnapshot = {
    ...live,
    slotCount: 4,
    extraSlots: [],
    layoutRevision: 5,
    libraryRevision: 1,
    metadataRevision: 4,
    adoptions: [],
  };
  const merged = mergeDemoSnapshot(live, reply);
  expect(merged).toMatchObject({ slotCount: 4, layoutRevision: 5, libraryRevision: 2 });
  expect(merged.adoptions).toEqual([adoption(A)]);
  expect(mergeDemoSnapshot(live, { ...live, slotCount: 9, layoutRevision: 4 })).toBe(live);
  expect(
    mergeDemoSnapshot(live, { ...live, metadataRevision: 6, adoptions: [] }).adoptions,
  ).toEqual([]);
});

it("numbers a version's notes in the order they were sent", () => {
  const note = (versionId: string, text: string) => ({
    versionId,
    requestId: text,
    slot: 1 as const,
    points: [{ x: 10, y: 20, text }],
    count: 1,
    createdAt: "2027-01-01T00:00:00.000Z",
  });
  expect(
    demoPins([note(A, "first"), note(B, "elsewhere"), note(A, "second")], A).map((pin) => pin.text),
  ).toEqual(["first", "second"]);
  expect(demoPins(undefined, A)).toEqual([]);
});

it("reads the last choice of the same task, and drops a cleared panel's old choice", () => {
  const card = { taskCardId: "card" as never };
  const adoptions = [adoption(A, card), adoption(C), adoption(B, card)];
  expect(demoAdoptionFor(adoptions, { taskCardId: "card" }, [])?.versionId).toBe(B);
  expect(demoAdoptionFor(adoptions, {}, [A, C])?.versionId).toBe(C);
  // A new round empties the panel; its drafts are first choices, not changes of mind.
  expect(demoAdoptionFor(adoptions, {}, [D])).toBeNull();
  expect(demoAdoptionFor(undefined, {}, [A])).toBeNull();
});

const ask = (extra: Partial<TaskCardAsk> = {}): TaskCardAsk => ({
  id: "ask",
  gate: "pick",
  question: "技能页采用哪一稿？",
  options: [],
  askedAt: "2027-01-01T00:00:00.000Z",
  ...extra,
});

it("decides what the bottom bar offers", () => {
  const base = { versionId: A, adoption: null, card: null };
  expect(demoDecision(base)).toEqual({
    kind: "choose",
    question: null,
    ship: false,
    change: false,
  });
  expect(demoDecision({ ...base, adoption: adoption(A, { text: "用第 1 稿的配色" }) })).toEqual({
    kind: "adopted",
    ship: false,
    note: "用第 1 稿的配色",
  });
  expect(demoDecision({ ...base, adoption: adoption(B) })).toMatchObject({ change: true });
  const versions = [
    { threadId: ThreadId.make("t"), versionId: A, label: "A 版" },
    { threadId: ThreadId.make("t"), versionId: B, label: "B 版" },
  ];
  const card = { status: "confirm", ask: ask({ demoVersions: versions }) } as const;
  expect(demoDecision({ ...base, versionId: B, card })).toMatchObject({
    question: "技能页采用哪一稿？",
  });
  expect(demoLabelFor(card, B)).toBe("B 版");
  expect(demoLabelFor(card, C)).toBeNull();
  expect(
    demoDecision({ ...base, card: { status: "check", ask: ask({ gate: "ship" }) } }),
  ).toMatchObject({ kind: "choose", ship: true });
  // A question about something else is not this bar's to answer.
  expect(
    demoDecision({ ...base, card: { status: "confirm", ask: ask({ gate: "merge" }) } }),
  ).toMatchObject({ question: null, ship: false });
  expect(demoDecision({ ...base, card: { status: "done", ask: null } })).toEqual({ kind: "none" });
});

it("groups the library by task, drafts in order and the newest version of each first", () => {
  const version = (
    versionId: string,
    draftNumber: number,
    seq: number,
    taskCardId?: string,
  ): VibeBossDemoVersion => ({
    id: versionId,
    authorId: `author-${draftNumber}`,
    agent: "codex",
    agentKind: "codex",
    title: null,
    seq,
    submittedAt: "2027-01-01T00:00:00.000Z",
    draftNumber,
    ...(taskCardId ? { taskCardId: taskCardId as never } : {}),
  });
  const groups = groupDemoVersions([
    version(A, 2, 2),
    version(B, 1, 1),
    version(C, 3, 1, "card"),
    version(D, 2, 1),
  ]);
  expect(groups.map((group) => [group.taskCardId, group.versions.map((v) => v.id)])).toEqual([
    [null, [B, A, D]],
    ["card", [C]],
  ]);
});

it("picks the screenshot for the theme and falls back to the light one", () => {
  const ready = { thumbnail: "ready" } as const;
  const own = "own/thumb.png";
  const dark = "own/thumb-dark.png";
  const path = (version: Parameters<typeof demoScreenshotPath>[2], theme: "light" | "dark") =>
    demoScreenshotPath("thread", "version", version, theme);
  expect(path({ thumbnail: "pending", thumbnailPath: own }, "light")).toBeNull();
  expect(path(ready, "dark")).toBe(".vibeboss/demo/thread/versions/version/thumb.png");
  expect(path({ ...ready, thumbnailPath: own }, "dark")).toBe(own);
  expect(path({ ...ready, thumbnailPath: own, darkThumbnailPath: dark }, "dark")).toBe(dark);
  expect(path({ ...ready, thumbnailPath: own, darkThumbnailPath: dark }, "light")).toBe(own);
});
