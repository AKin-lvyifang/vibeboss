import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import { memoryProposalExamples } from "./vibebossMemoryProposal.examples.ts";
import {
  MemoryProposal,
  MemoryProposalResolveAll,
  MemoryPropose,
  MEMORY_PROPOSAL_METHODS,
} from "./vibebossMemoryProposal.ts";

const decodeCard = Schema.decodeUnknownSync(MemoryProposal);
const validBatch = Schema.is(MemoryProposalResolveAll);

describe("memory proposal wire compatibility", () => {
  it.each(Object.entries(memoryProposalExamples))(
    "decodes the %s client fixture",
    (_name, card) => {
      expect(decodeCard(card)).toEqual(card);
    },
  );
  it("rejects unlisted destinations and pitfall categories before a proposal is created", () => {
    const valid = Schema.is(MemoryPropose);
    expect(valid({ items: [{ kind: "directory", path: "/tmp", text: "x" }] })).toBe(false);
    expect(
      valid({
        items: [
          {
            kind: "pitfall",
            scene: "other",
            title: "Button",
            avoid: "Duplicate",
            want: "Save",
            recallWhen: "Buttons",
          },
        ],
      }),
    ).toBe(false);
  });
  it("requires the revision shown for a bulk decision", () => {
    expect(MEMORY_PROPOSAL_METHODS.vibebossMemoryProposalResolveAll).toBe(
      "vibeboss.memoryProposal.resolveAll",
    );
    expect(validBatch({ threadId: "t", proposalId: "p", clientRequestId: "r" })).toBe(false);
  });
});
