import appCss from "../../index.css?inline";
import { useRef } from "react";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import { sidebarThreadKeyAtY } from "../Sidebar.logic";
import {
  restrictToSidebarBounds,
  SHELF_DOCK_LIST_CLASS_NAME,
  shelfDockHeaderClassName,
  SidebarShelfDock,
} from "./SidebarShelfDock";

function useAppCss() {
  const stack = new DisposableStack();
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  stack.defer(() => style.remove());
  return stack;
}

function List(props: { height: number }) {
  const motionRef = useRef(null);
  const shiftGuardRef = useRef(null);
  return (
    <div style={{ height: props.height, width: 260, display: "flex", flexDirection: "column" }}>
      <div className="min-h-0 flex-1 [container-type:size]">
        <div data-slot="scroll-area-viewport" className="h-full overflow-auto">
          <ul data-testid="list" className="flex min-h-full flex-col">
            {Array.from({ length: 12 }, (_, row) => (
              <li key={row} data-thread-item={`main-${row}`} className="h-15">
                {`Main ${row}`}
              </li>
            ))}
            <SidebarShelfDock motionRef={motionRef} shiftGuardRef={shiftGuardRef}>
              <li data-testid="header" className={`h-8 ${shelfDockHeaderClassName(0, 1)}`}>
                <button type="button" data-sidebar-row="shelf:settled" className="h-full w-full">
                  Settled
                </button>
              </li>
              {Array.from({ length: 3 }, (_, row) => (
                <li key={row} data-thread-item={`settled-${row}`} className="h-9">
                  {`Settled ${row}`}
                </li>
              ))}
            </SidebarShelfDock>
          </ul>
        </div>
      </div>
    </div>
  );
}

it("sweeps only the rows visible under the pointer, not those under the dock", async () => {
  using _css = useAppCss();
  await using screen = await render(<List height={600} />);
  const list = screen.getByTestId("list").element() as HTMLElement;
  const row = screen.container.querySelector<HTMLElement>('[data-thread-item="settled-1"]')!;
  const rect = row.getBoundingClientRect();
  expect(sidebarThreadKeyAtY(list, rect.top + rect.height / 2)).toBe("settled-1");
  const dock = screen.container.querySelector<HTMLElement>("[data-sidebar-dock]")!;
  expect(sidebarThreadKeyAtY(list, dock.getBoundingClientRect().top - 1)).toMatch(/^main-/);
});

it("points at no row while the pointer is on a pinned shelf header", async () => {
  using _css = useAppCss();
  await using screen = await render(<List height={600} />);
  const list = screen.getByTestId("list").element() as HTMLElement;
  const header = screen.getByTestId("header").element().getBoundingClientRect();
  expect(sidebarThreadKeyAtY(list, header.top + header.height / 2)).toBeNull();
});

const SHELVES = ["working", "snoozed", "settled"] as const;

function RevealList(props: { height: number; openRow?: string }) {
  const motionRef = useRef(null);
  const shiftGuardRef = useRef(null);
  return (
    <div style={{ height: props.height, width: 260, display: "flex", flexDirection: "column" }}>
      <div className="min-h-0 flex-1 [container-type:size]">
        <div data-slot="scroll-area-viewport" className="h-full overflow-auto">
          <ul className={`flex min-h-full flex-col ${SHELF_DOCK_LIST_CLASS_NAME}`}>
            {Array.from({ length: 12 }, (_, row) => (
              <li key={row} className="h-15">
                <div
                  data-sidebar-row={`main-${row}`}
                  aria-current={props.openRow === `main-${row}` ? "page" : undefined}
                  // Like the route reveal: the open row scrolls itself into view as it mounts,
                  // ahead of the dock that follows it.
                  ref={(node) => {
                    if (props.openRow === `main-${row}`) node?.scrollIntoView({ block: "nearest" });
                  }}
                  className="h-full"
                >{`Main ${row}`}</div>
              </li>
            ))}
            <SidebarShelfDock motionRef={motionRef} shiftGuardRef={shiftGuardRef}>
              {SHELVES.flatMap((shelf, index) => [
                <li
                  key={shelf}
                  data-testid={`sidebar-${shelf}-header`}
                  className={`h-8 ${shelfDockHeaderClassName(index, SHELVES.length)}`}
                >
                  {shelf}
                </li>,
                ...Array.from({ length: 6 }, (_, row) => (
                  <li key={`${shelf}-${row}`} className="h-9">
                    <div data-sidebar-row={`${shelf}-${row}`} className="h-full">
                      {`${shelf} ${row}`}
                    </div>
                  </li>
                )),
              ])}
            </SidebarShelfDock>
          </ul>
        </div>
      </div>
    </div>
  );
}

it("reveals rows clear of the pinned dock and of the headers pinned inside it", async () => {
  using _css = useAppCss();
  await using screen = await render(<RevealList height={600} />);
  const dockHeight = () => {
    const dock = screen.container.querySelector<HTMLElement>("[data-sidebar-dock]")!;
    return dock
      .closest<HTMLElement>('[data-slot="scroll-area-viewport"]')!
      .style.getPropertyValue("--shelf-dock-height");
  };
  await vi.waitFor(() =>
    expect(dockHeight()).toBe(
      `${screen.container.querySelector<HTMLElement>("[data-sidebar-dock]")!.offsetHeight}px`,
    ),
  );
  const row = (key: string) =>
    screen.container.querySelector<HTMLElement>(`[data-sidebar-row="${key}"]`)!;
  const dock = screen.container.querySelector<HTMLElement>("[data-sidebar-dock]")!;
  const header = (shelf: string) =>
    screen.getByTestId(`sidebar-${shelf}-header`).element().getBoundingClientRect();

  // A list row just past the dock's top edge would be hidden behind it.
  await act(() => row("main-5").scrollIntoView({ block: "nearest" }));
  expect(row("main-5").getBoundingClientRect().bottom).toBeLessThanOrEqual(
    dock.getBoundingClientRect().top + 1,
  );

  // Working's last row would stop under the Snoozed and Settled headers pinned below it.
  dock.scrollTop = 0;
  await act(() => row("working-5").scrollIntoView({ block: "nearest" }));
  expect(row("working-5").getBoundingClientRect().bottom).toBeLessThanOrEqual(
    header("snoozed").top + 1,
  );

  // Settled's first row would stop under all three headers pinned above it.
  dock.scrollTop = dock.scrollHeight;
  await act(() => row("settled-0").scrollIntoView({ block: "nearest" }));
  expect(row("settled-0").getBoundingClientRect().top).toBeGreaterThanOrEqual(
    header("settled").bottom - 1,
  );
});

it("reveals the open row again once the dock first reserves its space", async () => {
  using _css = useAppCss();
  await using screen = await render(<RevealList height={600} openRow="main-5" />);
  const dock = screen.container.querySelector<HTMLElement>("[data-sidebar-dock]")!;
  const open = screen.container.querySelector<HTMLElement>('[data-sidebar-row="main-5"]')!;
  await vi.waitFor(() =>
    expect(open.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      dock.getBoundingClientRect().top + 1,
    ),
  );
});

it("reserves no reveal space when the dock scrolls with a short list", async () => {
  using _css = useAppCss();
  await using screen = await render(<RevealList height={200} />);
  const viewport = screen.container.querySelector<HTMLElement>(
    '[data-slot="scroll-area-viewport"]',
  )!;
  await vi.waitFor(() =>
    expect(viewport.style.getPropertyValue("--shelf-dock-height")).toBe("0px"),
  );
  const settled = screen.container.querySelector<HTMLElement>('[data-sidebar-row="settled-0"]')!;
  expect(settled.style.scrollMarginTop).toBe("0rem");
});

it("lets the dock scroll with the list when the list is too short to pin it", async () => {
  using _css = useAppCss();
  await using screen = await render(<List height={200} />);
  const dock = screen.container.querySelector<HTMLElement>("[data-sidebar-dock]")!;
  expect(getComputedStyle(dock).position).toBe("static");
  expect(dock.scrollHeight).toBe(dock.clientHeight);
  expect(getComputedStyle(screen.getByTestId("header").element()).position).toBe("static");
});

function Dock() {
  const motionRef = useRef(null);
  const shiftGuardRef = useRef(null);
  const shelves = ["Working", "Snoozed", "Settled"];
  return (
    <div style={{ height: 600, width: 260, display: "flex", flexDirection: "column" }}>
      <div className="min-h-0 flex-1 [container-type:size]">
        <ul className="flex h-full flex-col">
          <SidebarShelfDock motionRef={motionRef} shiftGuardRef={shiftGuardRef}>
            {shelves.flatMap((shelf, index) => [
              <li
                key={shelf}
                data-testid={shelf}
                className={`h-8 ${shelfDockHeaderClassName(index, shelves.length)}`}
              >
                {shelf}
              </li>,
              ...Array.from({ length: 12 }, (_, row) => (
                <li key={`${shelf}-${row}`} className="h-9">
                  {`${shelf} ${row}`}
                </li>
              )),
            ])}
          </SidebarShelfDock>
        </ul>
      </div>
    </div>
  );
}

it("keeps every shelf header in view while the dock scrolls its rows", async () => {
  using _css = useAppCss();
  await using screen = await render(<Dock />);
  const dock = screen.container.querySelector<HTMLElement>("[data-sidebar-dock]")!;
  expect(dock.clientHeight).toBeLessThanOrEqual(300);
  expect(dock.scrollHeight).toBeGreaterThan(dock.clientHeight);
  for (const scrollTop of [0, dock.scrollHeight / 2, dock.scrollHeight]) {
    await act(() => {
      dock.scrollTop = scrollTop;
    });
    const bounds = dock.getBoundingClientRect();
    const headers = ["Working", "Snoozed", "Settled"].map((shelf) =>
      screen.getByTestId(shelf).element().getBoundingClientRect(),
    );
    for (const [index, header] of headers.entries()) {
      expect(header.top, `header ${index} at ${scrollTop}`).toBeGreaterThanOrEqual(bounds.top - 1);
      expect(header.bottom, `header ${index} at ${scrollTop}`).toBeLessThanOrEqual(
        bounds.bottom + 1,
      );
      // No header covers another.
      if (index > 0) expect(header.top).toBeGreaterThanOrEqual(headers[index - 1]!.bottom - 1);
    }
  }
});

it("keeps a row dragged out of the dock inside the sidebar list, not the dock", () => {
  const rect = { top: 700, bottom: 736, left: 0, right: 260, width: 260, height: 36 };
  const bounds = { top: 100, bottom: 760, left: 0, right: 260, width: 260, height: 660 };
  const move = (y: number) =>
    restrictToSidebarBounds(
      {
        transform: { x: 0, y, scaleX: 1, scaleY: 1 },
        draggingNodeRect: rect,
      } as Parameters<typeof restrictToSidebarBounds>[0],
      bounds,
    ).y;
  expect(move(-580)).toBe(-580);
  expect(move(-900)).toBe(-600);
  expect(move(100)).toBe(24);
});
