import { prepareMarkdownChunk, splitMarkdown } from "@t3tools/shared/markdownChunks";
import { expect, it } from "vite-plus/test";

import { wordsHast } from "~/markdown/wordsHast";
import {
  collectPieceHeadings,
  headingPlace,
  mayHaveHeadings,
  resolveOutlineView,
} from "./markdownOutline.logic";

const headings = (markdown: string) =>
  mayHaveHeadings(markdown)
    ? collectPieceHeadings(
        wordsHast(markdown, {
          math: true,
          breaks: false,
          escapeHtml: false,
          insights: false,
          extensions: {},
        }),
      )
    : [];

it("lists the headings a reader sees, as plain text", () => {
  expect(
    headings(
      [
        "# Plan **bold** [link](https://example.com) `code`[^1]",
        "```sh\n# not a heading\n```",
        "    # indented code",
        "Setext\n---",
        "##",
        "## Same",
        "<h3>Raw</h3>",
        "## Same",
        "[^1]: Note.",
      ].join("\n\n"),
    ),
  ).toEqual([
    { level: 1, text: "Plan bold link code", nth: 0, folds: [], startsHidden: false },
    { level: 2, text: "Setext", nth: 1, folds: [], startsHidden: false },
    // The empty heading is not listed, but it is rendered, so it keeps its place in the count.
    { level: 2, text: "Same", nth: 3, folds: [], startsHidden: false },
    { level: 3, text: "Raw", nth: 4, folds: [], startsHidden: false },
    { level: 2, text: "Same", nth: 5, folds: [], startsHidden: false },
  ]);
  expect(headings("Only prose.\n\n- a list\n- of items")).toEqual([]);
  expect(headings("# One title\n\nText.")).toHaveLength(1);
});

it("keeps same-named headings apart across the pieces of a long file", () => {
  const source = Array.from(
    { length: 40 },
    (_, index) => `## Same\n\n${`Part ${index}. `.repeat(60)}`,
  ).join("\n\n");
  const { chunks, definitions, footnotes } = splitMarkdown(source);
  expect(chunks.length).toBeGreaterThan(1);
  const places = chunks.flatMap((chunk, piece) =>
    headings(prepareMarkdownChunk(chunk.text, piece, definitions, footnotes).text).map(
      ({ nth }) => `${piece}:${nth}`,
    ),
  );
  expect(new Set(places).size).toBe(40);
});

it("numbers headings per fold, so a closed fold does not shift the ones after it", () => {
  const listed = headings(
    [
      "# Start",
      "<details>\n<summary><h2>Summary</h2></summary>",
      "## Hidden",
      "<details open>\n<summary>Inner</summary>",
      "### Deep",
      "</details>",
      "## Hidden too",
      "</details>",
      "<details open>\n<summary>Open</summary>",
      "## Shown",
      "</details>",
      "## End",
    ].join("\n\n"),
  );
  expect(
    listed.map(({ text, folds, nth, startsHidden }) => [
      text,
      headingPlace(folds, nth),
      startsHidden,
    ]),
  ).toEqual([
    ["Start", "0", false],
    ["Summary", "1", false],
    ["Hidden", "0/0", true],
    ["Deep", "0/0/0", true],
    ["Hidden too", "0/1", true],
    ["Shown", "1/0", false],
    ["End", "2", false],
  ]);
});

it.each([
  { name: "the top", tops: [120, 300, 900], view: { current: 0, inView: [0, 1] } },
  { name: "just after a jump", tops: [-400, 124, 900], view: { current: 1, inView: [1] } },
  { name: "inside a long section", tops: [-900, -500, 1200], view: { current: 1, inView: [1] } },
  { name: "before the first heading", tops: [800, 900], view: { current: 0, inView: [] } },
  { name: "the end", tops: [-900, -500, 300], view: { current: 1, inView: [1, 2] } },
  { name: "a closed fold", tops: [110, null, null, 400], view: { current: 0, inView: [0, 3] } },
])("marks the sections on screen at $name", ({ tops, view }) => {
  expect(resolveOutlineView(tops, 100, 700)).toEqual(view);
});
