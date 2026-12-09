import { describe, expect, it } from "vite-plus/test";

import { countSkippedReleases, decideVibeBossWhatsNew } from "./VibeBossWhatsNew.ts";

describe("decideVibeBossWhatsNew", () => {
  it("shows once per upgrade and stays quiet on fresh installs and downgrades", () => {
    const decide = (lastSeenVersion: string | null, hasExistingData = true) =>
      decideVibeBossWhatsNew({ currentVersion: "0.1.60", lastSeenVersion, hasExistingData });
    expect(decide("0.1.59")).toBe("show");
    expect(decide("0.1.60")).toBe("none");
    expect(decide("0.1.61")).toBe("record");
    expect(decide(null, false)).toBe("record");
    expect(decide(null, true)).toBe("show");
  });
});

describe("countSkippedReleases", () => {
  it("counts published stable releases between the last seen and current versions", () => {
    const releases = [
      { tag_name: "v0.1.60" },
      { tag_name: "v0.1.59" },
      { tag_name: "v0.1.58" },
      { tag_name: "v0.1.58-nightly.1" },
      { tag_name: "v0.1.57", draft: true },
      { tag_name: "v0.1.56" },
    ];
    expect(countSkippedReleases(releases, "0.1.56", "0.1.60")).toBe(2);
    expect(countSkippedReleases(releases, "0.1.59", "0.1.60")).toBe(0);
  });
});
