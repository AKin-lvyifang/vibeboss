import { describe, expect, it } from "vite-plus/test";

import { showsMemoryToConfirm } from "./threadMemoryStatus";

describe("showsMemoryToConfirm", () => {
  it("marks an idle or finished row with memory waiting", () => {
    expect(showsMemoryToConfirm("ready", 2)).toBe(true);
    expect(showsMemoryToConfirm("failed", 1)).toBe(true);
  });

  it("keeps approvals, questions, guest requests and work ahead of it", () => {
    for (const status of [
      "approval",
      "input",
      "request",
      "action",
      "working",
      "preparing",
      "waiting",
    ] as const) {
      expect(showsMemoryToConfirm(status, 3), status).toBe(false);
    }
  });

  it("shows nothing without memory waiting, including from older servers", () => {
    expect(showsMemoryToConfirm("ready", 0)).toBe(false);
    expect(showsMemoryToConfirm("ready", undefined)).toBe(false);
  });
});
