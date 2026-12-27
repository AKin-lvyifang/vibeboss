import { expect, it } from "vite-plus/test";

import {
  bailianDisplayPercent,
  bailianQuotaWindow,
  formatBailianRemainingPercent,
  formatBailianUsedPercent,
} from "./bailianQuota.logic";

it("formats Bailian usage percentages without rounding tiny usage to zero", () => {
  expect(formatBailianUsedPercent(0)).toBe("0");
  expect(formatBailianRemainingPercent(0)).toBe("100");
  expect(formatBailianUsedPercent(0.004)).toBe("<0.01");
  expect(formatBailianRemainingPercent(0.004)).toBe(">99.99");
  expect(formatBailianUsedPercent(0.8643)).toBe("0.86");
  expect(formatBailianRemainingPercent(0.8643)).toBe("99.14");
  expect(formatBailianUsedPercent(12.5)).toBe("12.5");
  expect(formatBailianRemainingPercent(12.5)).toBe("87.5");
  expect(formatBailianUsedPercent(99.1357)).toBe("99.14");
  expect(formatBailianRemainingPercent(99.1357)).toBe("0.86");
  expect(formatBailianUsedPercent(99.994)).toBe(">99.99");
  expect(formatBailianRemainingPercent(99.994)).toBe("<0.01");
  expect(formatBailianUsedPercent(100)).toBe("100");
  expect(formatBailianRemainingPercent(100)).toBe("0");
});

it("switches the bar and reset window between used and remaining values", () => {
  const snapshot = {
    status: "ok" as const,
    checkedAt: "2026-12-27T08:00:00.000Z",
    usedPercent: 0.8643,
    resetsAt: "2027-01-15T09:30:00.000Z",
  };
  expect(bailianDisplayPercent(snapshot.usedPercent, true)).toBe(0.8643);
  expect(bailianDisplayPercent(snapshot.usedPercent, false)).toBe(99.1357);
  expect(bailianQuotaWindow(snapshot)).toEqual({
    id: "bailian_token_plan_monthly",
    kind: "monthly",
    label: "Monthly",
    usedPercent: 0.8643,
    resetsAt: "2027-01-15T09:30:00.000Z",
  });
  expect(
    bailianQuotaWindow({
      status: "no_data",
      checkedAt: "2026-12-27T08:00:00.000Z",
    }),
  ).toBeUndefined();
});
