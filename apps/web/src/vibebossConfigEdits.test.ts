import type { VibeBossConfig } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import {
  applyEdits,
  editsBetween,
  isConfigConflict,
  mergeEdits,
  pendingEdits,
  toPatch,
  withoutSent,
} from "./vibebossConfigEdits";

const saved = {
  version: 1,
  sharedRules: "旧记忆",
  leadRules: "先给结论",
  perAgent: {},
  lead: { providerInstanceId: "claude", note: "" },
  members: [],
  reviewModel: { providerInstanceId: "codex", model: "x" },
} as unknown as VibeBossConfig;

it("keeps only the fields that changed", () => {
  expect(editsBetween(saved, { ...saved, leadRules: "改了" })).toEqual({ leadRules: "改了" });
  expect(pendingEdits(saved, { leadRules: "先给结论" })).toBeNull();
});

it("lays edits over a newer saved config without carrying old fields back", () => {
  const newer = { ...saved, sharedRules: "智能体刚改的记忆" };
  const edits = pendingEdits(newer, { leadRules: "改了" });
  expect(edits).toEqual({ leadRules: "改了" });
  expect({ ...newer, ...edits }.sharedRules).toBe("智能体刚改的记忆");
});

it("sends a cleared optional field as null", () => {
  expect(toPatch({ reviewModel: undefined, leadRules: "x" })).toEqual({
    reviewModel: null,
    leadRules: "x",
  });
});

it("recognizes a version conflict", () => {
  expect(isConfigConflict({ _tag: "VibeBossError", code: "config_conflict" })).toBe(true);
  expect(isConfigConflict({ _tag: "VibeBossError" })).toBe(false);
});

it("after a conflict, sends only the agents edited here and shows the others as saved", () => {
  const before = { ...saved, perAgent: { claude: "旧 Claude", codex: "旧 Codex" } };
  const edits = editsBetween(before, {
    ...before,
    perAgent: { ...before.perAgent, codex: "新 Codex" },
  });
  expect(edits).toEqual({ perAgent: { codex: "新 Codex" } });
  const reloaded = { ...before, perAgent: { claude: "别人存的 Claude", codex: "旧 Codex" } };
  const retry = pendingEdits(reloaded, edits);
  expect(toPatch(retry ?? {})).toEqual({ perAgent: { codex: "新 Codex" } });
  expect(applyEdits(reloaded, retry).perAgent).toEqual({
    claude: "别人存的 Claude",
    codex: "新 Codex",
  });
});

it("keeps what was typed while a save was in flight", () => {
  const sent = { leadRules: "先给结论", perAgent: { codex: "a" } };
  const typedSince = { leadRules: "先给结论，再说风险", perAgent: { codex: "a", claude: "b" } };
  expect(withoutSent(typedSince, sent)).toEqual({
    leadRules: "先给结论，再说风险",
    perAgent: { claude: "b" },
  });
  expect(withoutSent(sent, sent)).toBeNull();
});

it("keeps a failed automatic save as an edit, under anything typed since", () => {
  const failed = {
    reviewModel: { providerInstanceId: "codex", model: "y", effort: "" },
    leadRules: "旧",
  };
  const typed = { leadRules: "新" };
  expect(mergeEdits(failed, typed)).toEqual({
    reviewModel: { providerInstanceId: "codex", model: "y", effort: "" },
    leadRules: "新",
  });
});
