import type { VibeBossConfig } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { editsBetween, isConfigConflict, pendingEdits, toPatch } from "./vibebossConfigEdits";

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
