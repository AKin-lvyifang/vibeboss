import { expect, it } from "vite-plus/test";

import {
  readRulesDraft,
  readRulesRead,
  readRulesWritten,
  rulesGuideToolOf,
} from "./vibebossRulesGuide";

it("recognizes the guide's tools under any MCP prefix", () => {
  expect(rulesGuideToolOf("mcp__t3-code__vibeboss_rules_propose")).toBe("propose");
  expect(rulesGuideToolOf("vibeboss_rules_read")).toBe("read");
  expect(rulesGuideToolOf("t3-code.vibeboss_rules_write")).toBe("write");
  expect(rulesGuideToolOf("vibeboss_rules_history")).toBeNull();
  expect(rulesGuideToolOf(null)).toBeNull();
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
