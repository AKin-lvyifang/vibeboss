import { prepareMarkdownChunk, splitMarkdown } from "@t3tools/shared/markdownChunks";
import { expect, it } from "vite-plus/test";

import { wordsHast } from "~/markdown/wordsHast";
import {
  collectPieceHeadings,
  mayHaveHeadings,
  resolveOutlineRange,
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
    { level: 1, text: "Plan bold link code", nth: 0 },
    { level: 2, text: "Setext", nth: 1 },
    // The empty heading is not listed, but it is rendered, so it keeps its place in the count.
    { level: 2, text: "Same", nth: 3 },
    { level: 3, text: "Raw", nth: 4 },
    { level: 2, text: "Same", nth: 5 },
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

it.each([
  { name: "the top", tops: [120, 300, 900], range: { first: 0, last: 1 } },
  { name: "just after a jump to the second", tops: [-400, 124, 900], range: { first: 1, last: 1 } },
  { name: "inside a long section", tops: [-900, -500, 1200], range: { first: 1, last: 1 } },
  { name: "before the first heading", tops: [800, 900], range: { first: 0, last: -1 } },
  { name: "the end", tops: [-900, -500, 300], range: { first: 1, last: 2 } },
])("marks the sections on screen at $name", ({ tops, range }) => {
  expect(resolveOutlineRange(tops, 100, 700)).toEqual(range);
});
