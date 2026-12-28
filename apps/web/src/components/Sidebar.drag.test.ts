import { describe, expect, it } from "vite-plus/test";
import { closestCenter, type CollisionDetection } from "@dnd-kit/core";
import type { SortingStrategy } from "@dnd-kit/sortable";
import {
  createSidebarCollisionDetection,
  createSidebarSortingStrategy,
  restrictBelowSidebarLabel,
  restrictCarriedRowsToScrollContent,
} from "./Sidebar.drag";
import {
  resolveSidebarDropTarget,
  sidebarListItemId,
  sidebarMarkerId,
  type SidebarListItem,
  type SidebarListMarker,
  type SidebarSection,
} from "./Sidebar.logic";

const thread = (key: string, section: SidebarSection): SidebarListItem => ({
  kind: "thread",
  key,
  section,
});
const marker = (marker: SidebarListMarker): SidebarListItem => ({ kind: "marker", marker });
const pinnedHeader = marker("pinned-header");
const divider = marker("pinned-divider");
const settledHeader = marker("settled-header");
const stationary = { x: 0, y: 0, scaleX: 1, scaleY: 1 };

function layout(
  items: readonly SidebarListItem[],
  active: string,
  over: string,
  scale = 1,
  cardHeight = 82,
) {
  let top = 100;
  const rects = items.map((item) => {
    const boundary =
      item.kind === "marker" &&
      (item.marker === "pinned-header" || item.marker === "pinned-divider");
    const height =
      item.kind === "group" || (item.kind === "thread" && item.group !== undefined)
        ? 36 * scale
        : item.kind === "thread"
          ? (item.section === "pinned" || item.section === "active" ? cardHeight : 36) * scale
          : boundary
            ? 24 * scale
            : (item.marker.endsWith("placeholder") ? 0 : 32) * scale;
    const rect = { top, height, bottom: top + height, left: 0, right: 260, width: 260 };
    top += height + (boundary || height === 0 ? 0 : 1);
    return rect;
  });
  const activeIndex = items.findIndex((item) => sidebarListItemId(item) === active);
  return {
    activeIndex,
    overIndex: items.findIndex((item) => sidebarListItemId(item) === over),
    activeNodeRect: rects[activeIndex]!,
    rects,
    index: 0,
  } satisfies Parameters<SortingStrategy>[0];
}

function preview(
  input: Parameters<typeof createSidebarSortingStrategy>[0],
  active: string,
  over: string,
  scale = 1,
) {
  const strategy = createSidebarSortingStrategy(input);
  const args = layout(input.items, active, over, scale);
  return new Map(
    input.items.map((item, index) => [sidebarListItemId(item), strategy({ ...args, index })]),
  );
}

describe("sidebar collision detection", () => {
  function collisionArgs(blockedAboveSource = false) {
    const rows = [thread("source", "active"), thread("blocked", "active")];
    const items = [
      pinnedHeader,
      divider,
      ...(blockedAboveSource ? rows.toReversed() : rows),
      settledHeader,
      marker("settled-placeholder"),
    ];
    const { rects, activeIndex, overIndex } = layout(items, "source", "blocked");
    const collisionRect = rects[overIndex]!;
    return {
      active: {
        id: "source",
        data: { current: {} },
        rect: { current: { initial: rects[activeIndex]!, translated: collisionRect } },
      },
      collisionRect,
      droppableRects: new Map(items.map((item, index) => [sidebarListItemId(item), rects[index]!])),
      droppableContainers: items.map((item, index) => ({
        id: sidebarListItemId(item),
        key: sidebarListItemId(item),
        disabled: false,
        data: { current: {} },
        node: { current: null },
        rect: { current: rects[index]! },
      })),
      pointerCoordinates: null,
    } satisfies Parameters<CollisionDetection>[0];
  }

  // regression: a group taller than the rows above it could not reach the first slot, because
  // the label clamp stops its heading before the middle of the block gets near the first row.
  it("moves a group by its leading edge and skips its own members", () => {
    const items: SidebarListItem[] = [
      pinnedHeader,
      divider,
      marker("active-placeholder"),
      thread("a", "active"),
      thread("b", "active"),
      { kind: "group", key: "heading", section: "active", group: "G" },
      ...["g1", "g2", "g3", "g4"].map((key): SidebarListItem => ({
        kind: "thread",
        key,
        section: "active",
        group: "G",
      })),
      thread("c", "active"),
      settledHeader,
    ];
    const { rects, activeIndex } = layout(items, "heading", "heading");
    const home = rects[activeIndex]!;
    const rectOf = (id: string) =>
      rects[items.findIndex((item) => sidebarListItemId(item) === id)]!;
    const checked: string[] = [];
    const detect = createSidebarCollisionDetection(
      (id) => {
        checked.push(id);
        return true;
      },
      { items },
    );
    const over = (top: number) => {
      const collisionRect = { ...home, top, bottom: top + home.height };
      return detect({
        active: {
          id: "heading",
          data: { current: {} },
          rect: { current: { initial: home, translated: collisionRect } },
        },
        collisionRect,
        droppableRects: new Map(
          items.map((item, index) => [sidebarListItemId(item), rects[index]!]),
        ),
        droppableContainers: [],
        pointerCoordinates: null,
      })[0]?.id;
    };
    expect(over(home.top + 20)).toBe("heading");
    expect(checked).toEqual([]);
    // The top edge passes the middle of the row above: one row up.
    expect(over(rectOf("b").top + 40)).toBe("b");
    // The heading rests on the first row while the middle of the block is still far below it.
    expect(over(rectOf("a").top)).toBe(sidebarMarkerId("active-placeholder"));
    // The bottom edge passes the middle of the row below the last member.
    expect(over(home.top + 42)).toBe("c");
    expect(checked).not.toContain("g1");
  });

  // The shelves sit at the end of the list, where the lifted card stops with its middle nearer to
  // Snoozed than to Settled. Snoozed takes no drops, so the card could not be settled.
  it("settles by the pointer where the lifted card cannot reach, except over its own place", () => {
    const items = [
      pinnedHeader,
      divider,
      thread("source", "active"),
      thread("last", "active"),
      marker("snoozed-header"),
      settledHeader,
      marker("settled-placeholder"),
    ];
    const { rects, activeIndex, overIndex } = layout(items, "source", "last");
    const last = rects[overIndex]!;
    const home = rects[activeIndex]!;
    const end = rects.at(-1)!.bottom;
    const atEnd = { ...home, top: end - home.height, bottom: end };
    const detect = createSidebarCollisionDetection(
      (id) => resolveSidebarDropTarget(items, "source", id) !== null,
      { items },
    );
    const over = (y: number, settledTop: number, collisionRect = atEnd) =>
      detect({
        ...collisionArgs(),
        active: {
          id: "source",
          data: { current: {} },
          rect: { current: { initial: home, translated: collisionRect } },
        },
        collisionRect,
        pointerCoordinates: { x: 130, y },
        droppableRects: new Map(
          items.map((item, index) => [sidebarListItemId(item), rects[index]!]),
        ),
        droppableContainers: items.map((item, index) => ({
          id: sidebarListItemId(item),
          key: sidebarListItemId(item),
          disabled: false,
          data: { current: {} },
          node: {
            current:
              item === settledHeader
                ? ({ getBoundingClientRect: () => ({ top: settledTop }) } as unknown as HTMLElement)
                : null,
          },
          rect: { current: rects[index]! },
        })),
      })[0]?.id;
    const settledTop = rects[items.indexOf(settledHeader)]!.top;
    expect(over(settledTop - 1, settledTop)).toBe("source");
    expect(over(settledTop, settledTop)).toBe(sidebarListItemId(settledHeader));
    // While Settled is the target, its heading moves up over the place the row left.
    expect(over(home.bottom, home.top)).toBe("source");
    // It also covers the last row's slot, which still takes the card on the way back.
    expect(over(last.top + 41, last.top, last)).toBe("last");
  });

  it.each([
    { sourceSection: "active", pins: 0 },
    { sourceSection: "active", pins: 1 },
    { sourceSection: "pinned", pins: 1 },
    { sourceSection: "settled", pins: 1 },
  ] as const)(
    "switches on crossing the divider row from $sourceSection with $pins pins",
    ({ sourceSection, pins }) => {
      const items = [
        pinnedHeader,
        ...(pins ? [thread("p", "pinned")] : []),
        ...(sourceSection === "pinned" ? [thread("source", "pinned")] : []),
        divider,
        thread("a", "active"),
        ...(sourceSection === "active" ? [thread("source", "active")] : []),
        settledHeader,
        ...(sourceSection === "settled" ? [thread("source", "settled")] : []),
      ];
      const { rects, activeIndex } = layout(items, "source", "a");
      const sourceRect = rects[activeIndex]!;
      let boundaryTop = 300;
      const boundaryNode = {
        querySelector: () => ({
          getBoundingClientRect: () => ({
            top: boundaryTop,
            bottom: boundaryTop + 16,
            left: 0,
            right: 260,
          }),
        }),
      } as unknown as HTMLElement;
      const detector = createSidebarCollisionDetection(() => true, {
        items,
        activationY: sourceSection === "pinned" ? 200 : 600,
      });
      const at = (center: number) => {
        const collisionRect = {
          ...sourceRect,
          top: center - sourceRect.height / 2,
          bottom: center + sourceRect.height / 2,
        };
        const args = {
          ...collisionArgs(),
          active: {
            id: "source",
            data: { current: {} },
            rect: { current: { initial: sourceRect, translated: collisionRect } },
          },
          collisionRect,
          pointerCoordinates: { x: 130, y: center },
          droppableRects: new Map(
            items.map((item, index) => [sidebarListItemId(item), rects[index]!]),
          ),
          droppableContainers: items.map((item, index) => ({
            id: sidebarListItemId(item),
            key: sidebarListItemId(item),
            disabled: false,
            data: { current: {} },
            node: {
              current:
                item === divider
                  ? boundaryNode
                  : item === settledHeader
                    ? ({ getBoundingClientRect: () => ({ top: 600 }) } as unknown as HTMLElement)
                    : null,
            },
            rect: { current: rects[index]! },
          })),
        };
        const over = detector(args)[0];
        return over ? resolveSidebarDropTarget(items, "source", String(over.id))?.section : null;
      };
      expect(at(330)).toBe("active");
      expect(at(317)).toBe("active");
      expect(at(316)).toBe("pinned");
      boundaryTop = 400;
      expect(at(316)).toBe("pinned");
      expect(at(399)).toBe("pinned");
      expect(at(400)).toBe("active");
      boundaryTop = 300;
      expect(at(400)).toBe("active");
      expect(at(317)).toBe("active");
      // Autoscroll carries the divider past a stationary pointer.
      for (const rect of rects) rect.top += 10;
      boundaryTop += 10;
      expect(at(317)).toBe("pinned");
    },
  );

  it("targets a shelf header under the pointer even when a card centers on a nearer row", () => {
    const items = [
      pinnedHeader,
      divider,
      thread("source", "active"),
      marker("working-header"),
      thread("w", "working"),
      settledHeader,
      marker("settled-placeholder"),
    ];
    const { rects, activeIndex } = layout(items, "source", "w");
    const droppableRects = new Map(
      items.map((item, index) => [sidebarListItemId(item), rects[index]!]),
    );
    const workingRow = droppableRects.get("w")!;
    const header = droppableRects.get(sidebarMarkerId("settled-header"))!;
    const detector = createSidebarCollisionDetection((id) => id !== "w");
    const args = {
      ...collisionArgs(),
      active: {
        id: "source",
        data: { current: {} },
        rect: { current: { initial: rects[activeIndex]!, translated: workingRow } },
      },
      collisionRect: workingRow,
      pointerCoordinates: { x: 130, y: header.top + header.height / 2 },
      droppableRects,
      droppableContainers: items.map((item, index) => ({
        id: sidebarListItemId(item),
        key: sidebarListItemId(item),
        disabled: false,
        data: { current: {} },
        node: { current: null },
        rect: { current: rects[index]! },
      })),
    };
    expect(closestCenter(args)[0]?.id).toBe("w");
    expect(detector(args)[0]?.id).toBe(sidebarMarkerId("settled-header"));
  });

  it("targets a pinned shelf header where it is now after the list scrolls mid-drag", () => {
    const items = [
      pinnedHeader,
      divider,
      thread("source", "active"),
      thread("a", "active"),
      settledHeader,
      marker("settled-placeholder"),
    ];
    const { rects, activeIndex } = layout(items, "source", "a");
    const header = rects[4]!;
    // dnd-kit moves measured rects up with the scrolled list; the docked header stays put.
    const scrolled = rects.map((rect) => ({
      ...rect,
      top: rect.top - 160,
      bottom: rect.bottom - 160,
    }));
    const liveNode = (rect: (typeof rects)[number]) =>
      ({
        getBoundingClientRect: () => rect,
        firstElementChild: null,
      }) as unknown as HTMLElement;
    const sourceRect = scrolled[3]!;
    const args = {
      ...collisionArgs(),
      active: {
        id: "source",
        data: { current: {} },
        rect: { current: { initial: rects[activeIndex]!, translated: sourceRect } },
      },
      collisionRect: sourceRect,
      pointerCoordinates: { x: 130, y: header.top + header.height / 2 },
      droppableRects: new Map(
        items.map((item, index) => [sidebarListItemId(item), scrolled[index]!]),
      ),
      droppableContainers: items.map((item, index) => ({
        id: sidebarListItemId(item),
        key: sidebarListItemId(item),
        disabled: false,
        data: { current: {} },
        node: { current: item === settledHeader ? liveNode(header) : null },
        rect: { current: scrolled[index]! },
      })),
    };
    const detector = createSidebarCollisionDetection(() => true);
    expect(detector(args)[0]?.id).toBe(sidebarMarkerId("settled-header"));
  });

  it("ignores a zero-height shelf placeholder scrolled out of the dock", () => {
    const items = [
      pinnedHeader,
      divider,
      thread("source", "active"),
      thread("a", "active"),
      settledHeader,
      marker("settled-placeholder"),
    ];
    const { rects, activeIndex } = layout(items, "source", "a");
    const rowA = rects[3]!;
    const pointerY = rowA.top + rowA.height / 2;
    // The placeholder sits above the dock's visible part, right where the pointer is.
    const dock = {
      getBoundingClientRect: () => ({ top: rowA.bottom + 40, bottom: rowA.bottom + 300 }),
    };
    const placeholder = {
      getBoundingClientRect: () => ({ top: pointerY, bottom: pointerY }),
      firstElementChild: null,
      parentElement: { closest: () => dock },
    } as unknown as HTMLElement;
    const args = {
      ...collisionArgs(),
      active: {
        id: "source",
        data: { current: {} },
        rect: { current: { initial: rects[activeIndex]!, translated: rowA } },
      },
      collisionRect: rowA,
      pointerCoordinates: { x: 130, y: pointerY },
      droppableRects: new Map(items.map((item, index) => [sidebarListItemId(item), rects[index]!])),
      droppableContainers: items.map((item, index) => ({
        id: sidebarListItemId(item),
        key: sidebarListItemId(item),
        disabled: false,
        data: { current: {} },
        node: {
          current:
            item.kind === "marker" && item.marker === "settled-placeholder" ? placeholder : null,
        },
        rect: { current: rects[index]! },
      })),
    };
    const detector = createSidebarCollisionDetection(() => true);
    expect(detector(args)[0]?.id).toBe("a");
  });

  it("never picks a list row hidden behind the pinned dock over a visible dock row", () => {
    const items = [
      pinnedHeader,
      divider,
      thread("source", "active"),
      thread("hidden", "active"),
      settledHeader,
      thread("s1", "settled"),
    ];
    const { rects, activeIndex } = layout(items, "source", "hidden");
    const hidden = rects[3]!;
    // The dock pins over the hidden row; its own row sits a little below that row's center.
    const dockRect = { top: hidden.top - 10, bottom: hidden.bottom + 200 };
    const visibleRow = { ...hidden, top: hidden.top + 70, bottom: hidden.top + 106, height: 36 };
    const contained = new Set<unknown>();
    const dockNode = {
      getBoundingClientRect: () => dockRect,
      contains: (node: unknown) => contained.has(node),
    };
    const inDock = (rect: { top: number; bottom: number }) => {
      const node = {
        getBoundingClientRect: () => rect,
        firstElementChild: null,
        parentElement: { closest: () => dockNode },
      };
      contained.add(node);
      return node as unknown as HTMLElement;
    };
    const nodes = new Map<string, HTMLElement>([
      [
        sidebarMarkerId("settled-header"),
        inDock({ top: dockRect.bottom - 32, bottom: dockRect.bottom }),
      ],
      ["s1", inDock(visibleRow)],
    ]);
    const collisionRect = { ...hidden, top: hidden.top + 20, bottom: hidden.bottom + 20 };
    const args = {
      ...collisionArgs(),
      active: {
        id: "source",
        data: { current: {} },
        rect: { current: { initial: rects[activeIndex]!, translated: collisionRect } },
      },
      collisionRect,
      pointerCoordinates: { x: 130, y: visibleRow.top + 18 },
      droppableRects: new Map(
        items.map((item, index) => {
          const id = sidebarListItemId(item);
          return [id, id === "s1" ? visibleRow : rects[index]!];
        }),
      ),
      droppableContainers: items.map((item, index) => {
        const id = sidebarListItemId(item);
        return {
          id,
          key: id,
          disabled: false,
          data: { current: {} },
          node: { current: nodes.get(id) ?? null },
          rect: { current: id === "s1" ? visibleRow : rects[index]! },
        };
      }),
    };
    const detector = createSidebarCollisionDetection(() => true);
    expect(closestCenter(args)[0]?.id).toBe("hidden");
    expect(detector(args)[0]?.id).toBe("s1");
  });

  it("ranks dock rows where they are now after the list scrolls mid-drag", () => {
    const items = [
      pinnedHeader,
      divider,
      thread("source", "active"),
      thread("a", "active"),
      settledHeader,
      thread("s1", "settled"),
    ];
    const { rects, activeIndex } = layout(items, "source", "a");
    const rowA = rects[3]!;
    // The dock sits below row "a"; its row s1 is under the pointer.
    const dockRect = { top: rowA.bottom + 20, bottom: rowA.bottom + 320 };
    const live = { ...rowA, top: rowA.bottom + 100, bottom: rowA.bottom + 136, height: 36 };
    // dnd-kit shifts its cached rect for s1 up by the 280 px the list scrolled; s1 did not move.
    const cached = { ...live, top: live.top - 280, bottom: live.bottom - 280 };
    const contained = new Set<unknown>();
    const dockNode = {
      getBoundingClientRect: () => dockRect,
      contains: (node: unknown) => contained.has(node),
    };
    const inDock = (rect: { top: number; bottom: number; height?: number }) => {
      const node = {
        getBoundingClientRect: () => ({
          left: 0,
          width: 260,
          height: rect.bottom - rect.top,
          ...rect,
        }),
        firstElementChild: null,
        parentElement: { closest: () => dockNode },
      };
      contained.add(node);
      return node as unknown as HTMLElement;
    };
    const nodes = new Map<string, HTMLElement>([
      [sidebarMarkerId("settled-header"), inDock({ top: dockRect.top, bottom: dockRect.top + 32 })],
      ["s1", inDock(live)],
    ]);
    const collisionRect = { ...live, top: live.top - 10, bottom: live.bottom - 10 };
    const droppableRects = new Map(
      items.map((item, index) => {
        const id = sidebarListItemId(item);
        return [id, id === "s1" ? cached : rects[index]!];
      }),
    );
    const args = {
      ...collisionArgs(),
      active: {
        id: "source",
        data: { current: {} },
        rect: { current: { initial: rects[activeIndex]!, translated: collisionRect } },
      },
      collisionRect,
      pointerCoordinates: { x: 130, y: live.top + 18 },
      droppableRects,
      droppableContainers: items.map((item, index) => {
        const id = sidebarListItemId(item);
        return {
          id,
          key: id,
          disabled: false,
          data: { current: {} },
          node: { current: nodes.get(id) ?? null },
          rect: { current: droppableRects.get(id) ?? rects[index]! },
        };
      }),
    };
    const detector = createSidebarCollisionDetection(() => true);
    expect(detector(args)[0]?.id).toBe("s1");
  });
});

describe("sidebar drag projection", () => {
  it.each([["a2", "a1"]])(
    "restores every row and marker when dragging %s out after hovering %s",
    (active, over) => {
      const items = [
        pinnedHeader,
        thread("p", "pinned"),
        divider,
        marker("active-placeholder"),
        thread("a1", "active"),
        thread("a2", "active"),
        marker("snoozed-header"),
        thread("z", "snoozed"),
        settledHeader,
        marker("settled-placeholder"),
        thread("s", "settled"),
      ];
      const input = {
        items,
        settledOrder: ["z", "s"],
        settledExpanded: true,
        snoozedThreadCount: 1,
      };
      const reordered = preview(input, active, over);
      expect([...reordered.values()].some((transform) => transform?.y !== 0)).toBe(true);

      const restored = preview({ ...input, enabled: false }, active, over);
      for (const transform of restored.values()) expect(transform).toEqual(stationary);

      expect(preview({ ...input, enabled: true }, active, over)).toEqual(reordered);
    },
  );

  const pinned = [
    pinnedHeader,
    thread("p1", "pinned"),
    thread("p2", "pinned"),
    divider,
    thread("a1", "active"),
    settledHeader,
    thread("s1", "settled"),
  ];

  it("keeps the pinned header above the gap when a lower pin moves to the top", () => {
    const result = preview(
      { items: pinned, settledOrder: [], settledExpanded: true },
      "p2",
      sidebarMarkerId("pinned-header"),
    );
    expect(result.get(sidebarMarkerId("pinned-header"))).toEqual(stationary);
    expect(result.get("p1")).toEqual({ ...stationary, y: 83 });
    expect(result.get(sidebarMarkerId("pinned-divider"))).toEqual(stationary);
    expect(result.get("a1")).toEqual(stationary);
  });

  it.each([["a1", -83, 0]] as const)(
    "opens the active pointer slot over %s without adding an empty pinned row",
    (over, a1Offset, a2Offset) => {
      const items = [
        pinnedHeader,
        thread("p", "pinned"),
        divider,
        thread("a1", "active"),
        thread("a2", "active"),
        settledHeader,
        thread("s", "settled"),
      ];
      const result = preview({ items, settledOrder: [], settledExpanded: true }, "p", over);
      expect(result.get(sidebarMarkerId("pinned-header"))).toEqual(stationary);
      expect(result.get(sidebarMarkerId("pinned-divider"))?.y).toBe(-83);
      expect(result.get("a1")?.y).toBe(a1Offset);
      expect(result.get("a2")?.y).toBe(a2Offset);
      expect(result.get(sidebarMarkerId("settled-header"))?.y).toBe(0);
    },
  );

  it("uses the canonical settled rank and the destination's slim height", () => {
    const items = [
      pinnedHeader,
      thread("p", "pinned"),
      divider,
      thread("a", "active"),
      settledHeader,
      thread("s1", "settled"),
      thread("s2", "settled"),
    ];
    const result = preview(
      { items, settledOrder: ["s1", "a", "s2"], settledExpanded: true },
      "a",
      "s2",
    );
    expect(result.get(sidebarMarkerId("settled-header"))?.y).toBe(-46);
    expect(result.get("s1")?.y).toBe(-46);
    expect(result.get("s2")?.y).toBe(-9);
  });

  it.each([["a1", 83]] as const)(
    "reserves a full card at the pointer slot over %s when a slim row enters Active",
    (over, firstOffset) => {
      const items = [
        pinnedHeader,
        thread("p", "pinned"),
        divider,
        thread("a1", "active"),
        thread("a2", "active"),
        settledHeader,
        thread("s", "settled"),
      ];
      const result = preview({ items, settledOrder: [], settledExpanded: true }, "s", over);
      expect(result.get("a1")?.y).toBe(firstOffset);
      expect(result.get("a2")?.y).toBe(83);
      expect(result.get(sidebarMarkerId("settled-header"))?.y).toBe(83);
    },
  );

  it("keeps shelves pinned over scrolled rows in place", () => {
    const items = [
      pinnedHeader,
      divider,
      thread("a1", "active"),
      thread("a2", "active"),
      thread("a3", "active"),
      settledHeader,
      marker("settled-placeholder"),
    ];
    const strategy = createSidebarSortingStrategy({
      items,
      settledOrder: [],
      settledExpanded: false,
    });
    const args = layout(items, "a1", sidebarMarkerId("settled-header"));
    // The dock sits at the viewport's bottom edge, above the last rows' flow positions.
    const rects = args.rects.map((rect, index) =>
      index < 5 ? rect : { ...rect, top: rect.top - 150, bottom: rect.bottom - 150 },
    );
    const result = items.map((_, index) => strategy({ ...args, rects, index }));
    expect(result[3]?.y).toBe(-83);
    expect(result[5]).toEqual(stationary);
    expect(result[6]).toEqual(stationary);
  });
  it.each(["active", "settled"] as const)(
    "keeps bottom-pinned shelves in place when %s lists a collapsed group",
    (section) => {
      const collapsed: SidebarListItem[] = [
        { kind: "group", key: "heading", section, group: "G" },
        { kind: "thread", key: "g1", section, group: "G", hidden: true },
      ];
      const items = [
        pinnedHeader,
        divider,
        // Groups list above ungrouped threads in Active.
        ...(section === "active" ? collapsed : []),
        thread("a1", "active"),
        thread("a2", "active"),
        settledHeader,
        marker("settled-placeholder"),
        thread("s1", "settled"),
        ...(section === "settled" ? collapsed : []),
      ];
      const isHidden = (item: SidebarListItem) => item.kind === "thread" && item.hidden === true;
      const mounted = layout(
        items.filter((item) => !isHidden(item)),
        "a1",
        "a2",
      );
      // Collapsed members mount no row, so dnd-kit leaves holes; the shelf sits 200px lower.
      const rects: typeof mounted.rects = Array(items.length);
      let next = 0;
      for (const [index, item] of items.entries()) {
        if (isHidden(item)) continue;
        const rect = mounted.rects[next++]!;
        rects[index] =
          index >= items.indexOf(settledHeader)
            ? { ...rect, top: rect.top + 200, bottom: rect.bottom + 200 }
            : rect;
      }
      const strategy = createSidebarSortingStrategy({
        items,
        settledOrder: [],
        settledExpanded: true,
      });
      const a2 = items.findIndex((item) => sidebarListItemId(item) === "a2");
      const args = { ...mounted, rects, activeIndex: a2 - 1, overIndex: a2 };
      expect(strategy({ ...args, index: a2 })?.y).toBe(-83);
      for (const id of [sidebarMarkerId("settled-header"), "s1", "heading"]) {
        expect(
          strategy({ ...args, index: items.findIndex((item) => sidebarListItemId(item) === id) }),
        ).toEqual(stationary);
      }
    },
  );

  it("updates the projection when the target or measured geometry changes", () => {
    const strategy = createSidebarSortingStrategy({
      items: pinned,
      settledOrder: [],
      settledExpanded: true,
    });
    const args = layout(pinned, "p1", "p1");
    expect(strategy({ ...args, index: 2 })?.y).toBe(0);
    const moved = strategy({ ...args, index: 2, overIndex: 4 });
    expect(moved?.y).toBe(-83);
    // A row that keeps its offset keeps its transform object, so the row does not render again.
    expect(strategy({ ...args, index: 2, overIndex: 2 })).toBe(moved);
    const smaller = layout(pinned, "p1", "a1", 0.75);
    expect(strategy({ ...smaller, index: 2 })?.y).toBe(-62.5);
  });

  it("keeps a group heading with its members while a thread or the group moves", () => {
    const items: SidebarListItem[] = [
      pinnedHeader,
      divider,
      thread("a", "active"),
      { kind: "group", key: "heading", section: "active", group: "G" },
      { kind: "thread", key: "g1", section: "active", group: "G" },
      { kind: "thread", key: "g2", section: "active", group: "G" },
      settledHeader,
      marker("settled-placeholder"),
    ];
    const input = { items, settledOrder: [], settledExpanded: true };
    // The card drops between the members: the heading and the first member close its gap.
    const joined = preview(input, "a", "g1");
    expect(["heading", "g1", "g2"].map((id) => joined.get(id)?.y)).toEqual([-83, -83, 0]);
    // The heading drags both members above the card.
    const lifted = preview(input, "heading", "a");
    expect(["a", "g1", "g2"].map((id) => lifted.get(id)?.y)).toEqual([111, -83, -83]);
  });

  // regression: #52953 a group drag counted an empty shelf's hint and lifted the bottom shelves
  it("keeps bottom-pinned shelves in place while a group moves", () => {
    const items: SidebarListItem[] = [
      pinnedHeader,
      divider,
      thread("a", "active"),
      { kind: "group", key: "heading", section: "active", group: "G" },
      { kind: "thread", key: "g1", section: "active", group: "G" },
      settledHeader,
      marker("settled-placeholder"),
    ];
    const strategy = createSidebarSortingStrategy({
      items,
      settledOrder: [],
      settledExpanded: true,
    });
    const args = layout(items, "heading", "a");
    // The shelf sits at the bottom of a taller list, below empty space.
    const rects = args.rects.map((rect, index) =>
      index < 5 ? rect : { ...rect, top: rect.top + 300, bottom: rect.bottom + 300 },
    );
    expect(strategy({ ...args, rects, index: 5 })?.y).toBe(0);
  });
});

describe("lifted card clearance", () => {
  const rect = (top: number, height: number) => ({
    top,
    bottom: top + height,
    height,
    left: 0,
    right: 260,
    width: 260,
  });
  const apply = (cardTop: number, cardHeight: number, y: number, listTop = 136, offset = 32) =>
    restrictBelowSidebarLabel(
      {
        transform: { ...stationary, y },
        containerNodeRect: rect(listTop, 500),
        draggingNodeRect: rect(cardTop, cardHeight),
        activatorEvent: null,
        active: null,
        activeNodeRect: null,
        over: null,
        overlayNodeRect: null,
        scrollableAncestors: [],
        scrollableAncestorRects: [],
        windowRect: null,
      },
      offset,
    );

  // regression: #10453 the label clamp must not swallow drags that are already below it
  it("preserves pointer movement below the label", () => {
    expect(apply(511, 36, -200).y).toBe(-200);
  });
});

describe("carried group rows", () => {
  const rect = (top: number, height: number) => ({
    top,
    bottom: top + height,
    height,
    left: 0,
    right: 260,
    width: 260,
  });
  // A 416px viewport at y=100 over 520px of content; the heading starts at y=442.
  const apply = (y: number, scrollTop: number, carriedHeight = 74) =>
    restrictCarriedRowsToScrollContent(
      {
        transform: { ...stationary, y },
        containerNodeRect: null,
        draggingNodeRect: rect(442, 36),
        activatorEvent: null,
        active: null,
        activeNodeRect: null,
        over: null,
        overlayNodeRect: null,
        scrollableAncestors: [{ scrollTop } as Element],
        scrollableAncestorRects: [rect(100, 416)],
        windowRect: null,
      },
      { height: carriedHeight, contentHeight: 520 },
    );

  // regression: #52953 members carried past the content end grew the scroll range without limit
  it("stops the heading where its members reach the end of the scroll content", () => {
    expect(apply(200, 0).y).toBe(620 - 74 - 478);
    expect(apply(200, 104).y).toBe(516 - 74 - 478);
  });

  it("lets a group whose members already run past the fold follow the pointer", () => {
    expect(apply(40, 0).y).toBe(40);
    expect(apply(-40, 0).y).toBe(-40);
  });
});
