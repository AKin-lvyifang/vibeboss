import { describe, expect, it } from "vite-plus/test";

import { memberSpeedChoice } from "./vibeboss.ts";

describe("memberSpeedChoice", () => {
  it("prefers a tier with the same id over one whose name matches", () => {
    const descriptors = [
      {
        id: "serviceTier",
        label: "Service Tier",
        type: "select" as const,
        options: [
          { id: "default", label: "Standard" },
          { id: "priority", label: "Fast" },
          { id: "fast", label: "Quick" },
        ],
      },
    ];
    expect(memberSpeedChoice(descriptors, "fast")?.id).toBe("fast");
    expect(memberSpeedChoice(descriptors, "Fast")?.id).toBe("fast");
    expect(memberSpeedChoice(descriptors, "quick")?.id).toBe("fast");
  });
});
