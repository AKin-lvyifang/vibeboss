import { expect, it } from "vite-plus/test";

import { standingDecisions } from "./vibebossTaskCards.ts";

const decision = (id: string, text: string, replaces?: string[]) => ({
  id,
  at: "2027-01-02T08:00:00.000Z",
  text,
  ...(replaces ? { replaces } : {}),
});

it("keeps everything said under the decision that stands now, newest first", () => {
  const rows = standingDecisions([
    decision("d1", "The button is blue"),
    decision("d2", "No board"),
    decision("d3", "The button is green", ["d1"]),
    decision("d4", "The button is red", ["d3"]),
    decision("d5", "Three tabs", ["d2"]),
    decision("d6", "Ideas get their own tab"),
  ]);
  expect(rows.map((row) => [row.decision.id, row.earlier.map(({ id }) => id)])).toEqual([
    ["d6", []],
    ["d5", ["d2"]],
    ["d4", ["d3", "d1"]],
  ]);
});
