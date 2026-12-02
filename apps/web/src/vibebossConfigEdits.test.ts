import type { VibeBossConfig } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import {
  draftsToSend,
  editsBetween,
  isConfigConflict,
  recordEdits,
  settleSaved,
  toPatch,
  withDrafts,
} from "./vibebossConfigEdits";

const saved = {
  version: 2,
  sharedRules: "旧记忆",
  leadRules: "先给结论",
  perAgent: { claude: "旧 Claude", codex: "旧 Codex" },
  lead: { providerInstanceId: "claude", note: "" },
  members: [],
  reviewModel: { providerInstanceId: "codex", model: "x", effort: "" },
} as unknown as VibeBossConfig;

it("after a conflict, sends only the agents edited here and shows the others as saved", () => {
  const { drafts } = recordEdits({}, 0, { perAgent: { codex: "新 Codex" } });
  expect(toPatch(draftsToSend(drafts, "all"))).toEqual({ perAgent: { codex: "新 Codex" } });
  const reloaded = { ...saved, perAgent: { claude: "别人存的 Claude", codex: "旧 Codex" } };
  expect(withDrafts(reloaded, drafts).perAgent).toEqual({
    claude: "别人存的 Claude",
    codex: "新 Codex",
  });
});

it("keeps what was typed while a save was in flight, even when typed back to the old value", () => {
  const first = recordEdits({}, 0, { perAgent: { codex: "B" } });
  const sent = draftsToSend(first.drafts, "all");
  const back = recordEdits(first.drafts, first.seq, { perAgent: { codex: "旧 Codex" } });
  const more = recordEdits(back.drafts, back.seq, { perAgent: { claude: "新 Claude" } });
  const left = settleSaved(more.drafts, sent);
  expect(Object.keys(left).toSorted()).toEqual(["perAgent:claude", "perAgent:codex"]);
  expect(toPatch(left)).toEqual({ perAgent: { codex: "旧 Codex", claude: "新 Claude" } });
  expect(settleSaved(first.drafts, sent)).toEqual({});
});

it("keeps a failed automatic save as a draft until a newer choice replaces it", () => {
  const failed = recordEdits({}, 0, {
    reviewModel: { providerInstanceId: "claude", model: "", effort: "" },
  });
  const newer = recordEdits(failed.drafts, failed.seq, {
    reviewModel: { providerInstanceId: "agy", model: "", effort: "" },
  });
  expect(withDrafts(saved, newer.drafts).reviewModel?.providerInstanceId).toBe("agy");
  expect(toPatch(draftsToSend(newer.drafts, ["reviewModel"]))).toEqual({
    reviewModel: { providerInstanceId: "agy", model: "", effort: "" },
  });
});

it("sends a cleared optional field as null", () => {
  const { drafts } = recordEdits({}, 0, { reviewModel: undefined, leadRules: "x" });
  expect(toPatch(drafts)).toEqual({ reviewModel: null, leadRules: "x" });
});

it("finds what an applied suggestion changed", () => {
  expect(editsBetween(saved, { ...saved, perAgent: { ...saved.perAgent, codex: "改" } })).toEqual({
    perAgent: { codex: "改" },
  });
});

it("recognizes a version conflict", () => {
  expect(isConfigConflict({ _tag: "VibeBossError", code: "config_conflict" })).toBe(true);
  expect(isConfigConflict({ _tag: "VibeBossError" })).toBe(false);
});
