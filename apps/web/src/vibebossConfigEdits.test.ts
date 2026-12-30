import type { VibeBossConfig } from "@t3tools/contracts/vibeboss";
import { expect, it } from "vite-plus/test";

import {
  draftsToSend,
  editsBetween,
  hasChanges,
  isConfigConflict,
  pruneUnchanged,
  rebaseStale,
  recordEdits,
  settleSaved,
  toPatch,
  withDrafts,
} from "./vibebossConfigEdits";

const saved = {
  version: 2,
  sharedRules: "旧记忆",
  leadRules: "先给结论",
  perAgent: { claude: "旧 Claude", codex: "A" },
  lead: { providerInstanceId: "claude", note: "" },
  members: [],
  reviewModel: { providerInstanceId: "codex", model: "x", effort: "" },
} as unknown as VibeBossConfig;

it("after a conflict, sends only the agents edited here and shows the others as saved", () => {
  const drafts = recordEdits({}, saved, { perAgent: { codex: "B" } }, 1).drafts;
  expect(toPatch(draftsToSend(drafts, "all"))).toEqual({ perAgent: { codex: "B" } });
  const reloaded = { ...saved, perAgent: { claude: "别人存的 Claude", codex: "A" } };
  expect(withDrafts(reloaded, pruneUnchanged(drafts)).perAgent).toEqual({
    claude: "别人存的 Claude",
    codex: "B",
  });
});

it("a field typed back to where it started is not a change and gives way on reload", () => {
  const typed = recordEdits({}, saved, { perAgent: { codex: "B" } }, 1).drafts;
  const back = recordEdits(typed, saved, { perAgent: { codex: "A" } }, 1).drafts;
  const more = recordEdits(back, saved, { perAgent: { claude: "新 Claude" } }, 1).drafts;
  expect(toPatch(draftsToSend(more, "all"))).toEqual({ perAgent: { claude: "新 Claude" } });
  const elsewhere = { ...saved, perAgent: { ...saved.perAgent, codex: "C" } };
  expect(withDrafts(elsewhere, pruneUnchanged(more)).perAgent.codex).toBe("C");
});

it("keeps what was typed while a save was in flight, even when typed back to the old value", () => {
  const first = recordEdits({}, saved, { perAgent: { codex: "B" } }, 1).drafts;
  const sent = draftsToSend(first, "all");
  const back = recordEdits(first, saved, { perAgent: { codex: "A" } }, 2).drafts;
  const more = recordEdits(back, saved, { perAgent: { claude: "新 Claude" } }, 3).drafts;
  const left = settleSaved(more, sent, withDrafts(saved, sent));
  expect(hasChanges(left)).toBe(true);
  expect(toPatch(draftsToSend(left, "all"))).toEqual({
    perAgent: { codex: "A", claude: "新 Claude" },
  });
  expect(settleSaved(first, sent, withDrafts(saved, sent))).toEqual({});
});

it("treats a cleared common rule and a missing one as the same draft base", () => {
  const first = recordEdits({}, saved, { commonRules: "draft" }, 1).drafts;
  expect(rebaseStale(first, first, { ...saved, commonRules: "" })).toBeNull();
  const cleared = recordEdits(first, saved, { commonRules: "" }, 2).drafts;
  expect(hasChanges(cleared)).toBe(false);
});

it("keeps a draft whose field was changed elsewhere, and only lets the next save replace it", () => {
  const drafts = recordEdits(
    {},
    saved,
    { leadRules: "我写的", perAgent: { codex: "B" } },
    1,
  ).drafts;
  expect(rebaseStale(drafts, drafts, { ...saved, sharedRules: "别处改的" })).toBeNull();
  const synced = { ...saved, leadRules: "同步来的" };
  const rebased = rebaseStale(drafts, drafts, synced)!;
  expect(toPatch(draftsToSend(rebased, "all"))).toEqual({
    leadRules: "我写的",
    perAgent: { codex: "B" },
  });
  expect(rebaseStale(rebased, rebased, synced)).toBeNull();
});

it("numbers edits from one counter and keeps drafts a save in flight still answers for", () => {
  const first = recordEdits({}, saved, { perAgent: { codex: "B" }, leadRules: "x" }, 7);
  expect(first.nextRev).toBe(9);
  expect(Object.values(first.drafts).map((draft) => draft.rev)).toEqual([7, 8]);
  const back = recordEdits(first.drafts, saved, { perAgent: { codex: "A" } }, first.nextRev);
  expect(Object.keys(pruneUnchanged(back.drafts, { "perAgent:codex": 7 }))).toContain(
    "perAgent:codex",
  );
  expect(Object.keys(pruneUnchanged(back.drafts))).not.toContain("perAgent:codex");
});

it("keeps a failed automatic save as a draft until a newer choice replaces it", () => {
  const failed = recordEdits(
    {},
    saved,
    {
      reviewModel: { providerInstanceId: "claude", model: "", effort: "" },
    },
    1,
  ).drafts;
  const newer = recordEdits(
    failed,
    saved,
    {
      reviewModel: { providerInstanceId: "agy", model: "", effort: "" },
    },
    1,
  ).drafts;
  expect(withDrafts(saved, newer).reviewModel?.providerInstanceId).toBe("agy");
  expect(toPatch(draftsToSend(newer, ["reviewModel"]))).toEqual({
    reviewModel: { providerInstanceId: "agy", model: "", effort: "" },
  });
});

it("sends a cleared optional field as null", () => {
  const drafts = recordEdits(
    {},
    { ...saved, commonRules: "one" },
    { commonRules: undefined, reviewModel: undefined, leadRules: "x" },
    1,
  ).drafts;
  expect(toPatch(draftsToSend(drafts, "all"))).toEqual({
    commonRules: null,
    reviewModel: null,
    leadRules: "x",
  });
});

it("finds the edits to restore after discarding a draft", () => {
  expect(editsBetween(saved, { ...saved, perAgent: { ...saved.perAgent, codex: "改" } })).toEqual({
    perAgent: { codex: "改" },
  });
});

it("recognizes a version conflict", () => {
  expect(isConfigConflict({ _tag: "VibeBossError", code: "config_conflict" })).toBe(true);
  expect(isConfigConflict({ _tag: "VibeBossError" })).toBe(false);
});
