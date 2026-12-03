import { expect, it } from "vite-plus/test";

import {
  confirmationText,
  readChangeDraft,
  isMemorySaved,
  readRulesDraft,
  readRulesRead,
  readRulesWritten,
  rulesGuideToolOf,
} from "@t3tools/client-runtime/rules-guide";

it("recognizes the guide's tools under any MCP prefix", () => {
  expect(rulesGuideToolOf("mcp__t3-code__vibeboss_rules_propose")).toBe("propose");
  expect(rulesGuideToolOf("vibeboss_rules_read")).toBe("read");
  expect(rulesGuideToolOf("vibeboss_rules_restore")).toBe("propose");
  expect(rulesGuideToolOf("t3-code.vibeboss_rules_write")).toBe("write");
  expect(rulesGuideToolOf("vibeboss_rules_history")).toBeNull();
  expect(rulesGuideToolOf(null)).toBeNull();
  expect(rulesGuideToolOf("mcp__other__personal_memory_update")).toBeNull();
});

it("reads each tool's result from the stored MCP envelope", () => {
  const envelope = (data: unknown) => ({
    content: [{ type: "text", text: JSON.stringify(data) }],
  });
  expect(
    readRulesRead(envelope({ memberCount: 3, detectedProviders: [{ id: "codex", models: [] }] })),
  ).toEqual({ memberCount: 3, detectedProviders: [{ id: "codex" }] });
  expect(
    readRulesWritten({ structuredContent: { version: "v2", pendingFiles: ["/a/AGENTS.md"] } }),
  ).toEqual({ version: "v2", pendingFiles: ["/a/AGENTS.md"] });
  expect(readRulesDraft(envelope({ draftId: "d1", members: [], leadRules: "先给结论" }))).toEqual({
    members: [],
    leadRules: "先给结论",
  });
  expect(readRulesWritten({ isError: true, content: [] })).toBeNull();
});

it("decodes pending and saved memory from stored tool outputs for both clients", () => {
  const output = { status: "pending", draftId: "d", changes: "+ Example" };
  expect(rulesGuideToolOf("mcp__vibeboss__personal_memory_update")).toBe("memory");
  expect(
    readChangeDraft("memory", { result: { content: [{ text: JSON.stringify(output) }] } }),
  ).toEqual(output);
  expect(isMemorySaved(output)).toBe(false);
  expect(isMemorySaved({ characters: 42 })).toBe(true);
  expect(isMemorySaved({ status: "saved", characters: 42 })).toBe(true);
  expect(confirmationText("d")).toBe("就这样 d");
  expect(
    readChangeDraft("propose", { draftId: "legacy", members: [], leadRules: "Old format" }),
  ).toEqual({ draftId: "legacy", changes: "Old format" });
});
