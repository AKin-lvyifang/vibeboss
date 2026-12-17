import { expect, it } from "vite-plus/test";

import { pendingKnowledgeSelection, saveKnowledgeSelection } from "./knowledgeSelectionWrites";

it("blocks the next send after a fast failure without blocking other conversations", async () => {
  await saveKnowledgeSelection("failed", async () => false);
  expect(pendingKnowledgeSelection("another")).toBeNull();
  expect(await pendingKnowledgeSelection("failed")).toBe(false);
  expect(pendingKnowledgeSelection("failed")).toBeNull();
});

it("uses the last queued choice even if the earlier write fails", async () => {
  const gate = Promise.withResolvers<boolean>();
  const first = saveKnowledgeSelection("rapid", () => gate.promise);
  const send = pendingKnowledgeSelection("rapid");
  const last = saveKnowledgeSelection("rapid", async () => true);
  gate.resolve(false);
  expect(await first).toBeNull();
  expect(await last).toBe(true);
  expect(await send).toBe(true);
  expect(pendingKnowledgeSelection("rapid")).toBeNull();
});
