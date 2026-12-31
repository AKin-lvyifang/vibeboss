import { demoDecision } from "@t3tools/client-runtime/vibeboss-demo-panel";
import { VIBEBOSS_DEMO_PAGE_SCRIPT } from "@t3tools/shared/vibebossDemoPage";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { type DemoNote, DemoPageFrame } from "./DemoPageStage";
import { DemoPanelView } from "./DemoPanelView";
import { type DemoDraft, DemoThumbnail } from "./VibeBossDemoSlots";

// The frame is an opaque origin, so the test asks the page to run its own steps.
const RUN = `<script>addEventListener("message", ({data}) => { if (typeof data === "string") eval(data) })</script>`;
const PAGE = `<!doctype html><style>
  body { margin: 0; height: 3000px; font: 16px/20px sans-serif }
  h2, li, #panes { position: absolute; margin: 0 } h2 { left: 20px; top: 100px; width: 200px }
  #list { position: absolute; left: 300px; top: 60px; width: 200px; height: 120px; overflow: auto }
  #list p { margin: 0; height: 40px }
</style>
<h2>Title</h2>
<div id="list">${[1, 2, 3, 4, 5, 6].map((row) => `<p>Row ${row}</p>`).join("")}</div>
<div id="panes" style="left:20px;top:200px;width:200px"><section><p style="margin:0">First pane</p></section></div>
<script>
  const pane = document.querySelector("#panes section");
  const show = (text) => { pane.innerHTML = '<p style="margin:0">' + text + "</p>" };
</script>${RUN}`;

const draft: DemoDraft = {
  key: "draft",
  author: { agent: "codex", agentKind: "codex" },
  title: "Notes",
  draftNumber: 1,
  label: null,
  seq: 1,
  old: false,
  mobile: false,
  pending: null,
  source: { key: "thread", title: "Thread", icon: null, size: null },
  decision: demoDecision({ versionId: "draft", adoption: null, card: null }),
  pins: [],
  movable: false,
  removable: false,
  feedback: true,
};
const nothing = () => {};

function Panel(props: {
  readonly html: string;
  readonly pins?: ReadonlyArray<DemoNote>;
  readonly mobile?: boolean;
  readonly onNote?: (note: DemoNote, shot: Blob | null) => void;
  readonly capture?: (element: Element) => Promise<Blob | null>;
}) {
  const [pins, setPins] = useState(props.pins ?? []);
  return (
    <div style={{ width: 640, height: 640 }}>
      <DemoPanelView
        drafts={[{ ...draft, pins, mobile: props.mobile === true }, null, null]}
        selected={0}
        onSelect={nothing}
        arrangeable={false}
        canAdd={false}
        onAdd={nothing}
        onRemove={nothing}
        onPlace={nothing}
        library={null}
        running
        renderPage={() => (
          <DemoPageFrame url={`data:text/html,${encodeURIComponent(props.html)}`} title="Page" />
        )}
        renderThumbnail={() => null}
        onOpenSource={null}
        capture={props.capture}
        note=""
        onNoteChange={nothing}
        onAdopt={async () => true}
        onAnnotate={async (_draft, _index, note, shot) => {
          props.onNote?.(note, shot);
          setPins((current) => [...current, note]);
          return true;
        }}
      />
    </div>
  );
}

const frame = () => document.querySelector("iframe")!;
const run = (code: string) => frame().contentWindow!.postMessage(code, "*");
/** Where a pin points, in the page's own pixels; null while it is hidden. */
const pinAt = (number: number) => {
  const pin = document.querySelector(`[data-demo-pin="${number}"]`)?.getBoundingClientRect();
  const box = frame().getBoundingClientRect();
  const scale = box.width / frame().clientWidth;
  return pin === undefined
    ? null
    : {
        x: Math.round((pin.left + pin.width / 2 - box.left) / scale),
        y: Math.round((pin.top + pin.height / 2 - box.top) / scale),
      };
};
const near = (x: number, y: number) => ({
  x: expect.closeTo(x, -0.5),
  y: expect.closeTo(y, -0.5),
});
const annotate = async (x: number, y: number, text: string) => {
  await page.getByRole("button", { name: "Add notes on the page" }).click();
  const box = frame().getBoundingClientRect();
  const scale = box.width / frame().clientWidth;
  const notes = document.querySelector("[data-demo-notes]")!;
  notes.dispatchEvent(
    new MouseEvent("click", {
      bubbles: true,
      clientX: box.left + x * scale,
      clientY: box.top + y * scale,
    }),
  );
  await page.getByRole("textbox", { name: "What to change here" }).fill(text);
  await userEvent.keyboard("{Enter}");
};

it("keeps notes on their elements through scrolling, tabs and a reload", async () => {
  const onNote = vi.fn();
  await using _screen = await render(
    <Panel html={PAGE + VIBEBOSS_DEMO_PAGE_SCRIPT} onNote={onNote} />,
  );
  await vi.waitFor(() => expect(frame().clientWidth).toBeGreaterThan(0));
  await annotate(40, 110, "Bigger");
  await vi.waitFor(() => expect(pinAt(1)).toEqual(near(40, 110)));
  expect(onNote.mock.calls[0]![0]).toMatchObject({
    text: "Bigger",
    target: { tag: "h2", text: "Title", selector: "h2", scroll: { x: 0, y: 0 } },
  });
  await annotate(320, 120, "Shorter");
  await vi.waitFor(() => expect(pinAt(2)).toEqual(near(320, 120)));
  expect(onNote.mock.calls[1]![0]).toMatchObject({
    target: { text: "Row 2", selector: "p:nth-of-type(2)", areaScroll: { x: 0, y: 0 } },
  });
  await annotate(40, 210, "Reword");
  await vi.waitFor(() => expect(pinAt(3)).toEqual(near(40, 210)));

  run("scrollTo(0, 60)");
  await vi.waitFor(() => expect(pinAt(1)).toEqual(near(40, 50)));
  run(`document.querySelector("#list").scrollTop = 30`);
  await vi.waitFor(() => expect(pinAt(2)).toEqual(near(320, 30)));
  // Out of the inner area's view, though still inside the page's.
  run(`document.querySelector("#list").scrollTop = 90`);
  await vi.waitFor(() => expect(pinAt(2)).toBeNull());
  expect(pinAt(1)).toEqual(near(40, 50));

  run(`show("Second pane")`);
  await vi.waitFor(() => expect(pinAt(3)).toBeNull());
  await expect.element(page.getByText("3 noted")).toBeVisible();
  run(`show("First pane")`);
  await vi.waitFor(() => expect(pinAt(3)).toEqual(near(40, 150)));

  await page.getByRole("button", { name: "Reload" }).click();
  await vi.waitFor(() => expect(pinAt(2)).toEqual(near(320, 120)));
  expect(pinAt(1)).toEqual(near(40, 110));
});

it("points at the element under a phone page's scaled pixels", async () => {
  const onNote = vi.fn();
  await using _screen = await render(
    <Panel html={PAGE + VIBEBOSS_DEMO_PAGE_SCRIPT} mobile onNote={onNote} />,
  );
  await vi.waitFor(() => expect(frame().clientWidth).toBe(390));
  await annotate(40, 110, "Bigger");
  await vi.waitFor(() => expect(pinAt(1)).toEqual(near(40, 110)));
  expect(onNote.mock.calls[0]![0]).toMatchObject({ target: { selector: "h2" } });
  run("scrollTo(0, 60)");
  await vi.waitFor(() => expect(pinAt(1)).toEqual(near(40, 50)));
});

it("sends a plain position from a page that does not answer", async () => {
  const onNote = vi.fn();
  const target = {
    tag: "h2",
    text: "Title",
    selector: "h2",
    offset: { x: 0, y: 0 },
    scroll: { x: 0, y: 0 },
  };
  await using _screen = await render(
    <Panel html={PAGE} pins={[{ x: 50, y: 50, text: "Old", target }]} onNote={onNote} />,
  );
  await vi.waitFor(() => expect(pinAt(1)).not.toBeNull());
  await annotate(40, 110, "Bigger");
  await vi.waitFor(() => expect(pinAt(2)).toEqual(near(40, 110)));
  expect(onNote.mock.calls[0]![0]).toEqual({
    x: expect.any(Number),
    y: expect.any(Number),
    text: "Bigger",
  });
});

it("pictures the page with its pins and without the note box", async () => {
  const onNote = vi.fn();
  const shot = new Blob(["picture"]);
  const seen: unknown[] = [];
  const capture = async (element: Element) => {
    seen.push({
      page: element.contains(frame()),
      pins: page.getByText("1", { exact: true }).elements().length > 0,
      box: document.querySelector("[data-demo-notes] form") !== null,
    });
    return shot;
  };
  await using _screen = await render(<Panel html={PAGE} onNote={onNote} capture={capture} />);
  await vi.waitFor(() => expect(frame().clientWidth).toBeGreaterThan(0));
  await annotate(40, 110, "Bigger");
  await vi.waitFor(() => expect(onNote).toHaveBeenCalledOnce());
  expect(onNote.mock.calls[0]![1]).toBe(shot);
  expect(seen).toEqual([{ page: true, pins: true, box: false }]);
});

const picture = (color: string) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4" fill="${color}"/></svg>`)}`;

it("keeps a thumbnail on screen until the next one has loaded", async () => {
  const thumbnail = (url: string | null) => (
    <DemoThumbnail url={url} author={draft.author} title="Notes" />
  );
  const visible = () =>
    [...document.querySelectorAll("img")]
      .filter((image) => image.checkVisibility({ visibilityProperty: true }))
      .map(({ src }) => src);
  await using screen = await render(thumbnail(picture("white")));
  await vi.waitFor(() => expect(visible()).toEqual([picture("white")]));
  await screen.rerender(thumbnail(null));
  expect(visible()).toEqual([picture("white")]);
  await screen.rerender(thumbnail(picture("black")));
  expect(visible()).toHaveLength(1);
  await vi.waitFor(() => expect(visible()).toEqual([picture("black")]));
  await screen.rerender(thumbnail("data:image/png,broken"));
  await vi.waitFor(() => expect(document.querySelectorAll("img")).toHaveLength(1));
  expect(visible()).toEqual([picture("black")]);
});
