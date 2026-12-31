import { RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";
import { isServiceApproval, serviceCall } from "./serviceApproval";

const approval = {
  requestId: RuntimeRequestId.make("service-approval:write:1"),
  requestKind: "permission",
  createdAt: "2026-12-31T00:00:00.000Z",
  responseCapability: "live",
  appName: "Stripe",
  reason: "service-always",
} as const;

describe("service approvals", () => {
  it("takes only the requests VibeBoss raises for a service plugin", () => {
    expect(isServiceApproval(approval)).toBe(true);
    expect(isServiceApproval({ ...approval, reason: "service-write" })).toBe(true);
    expect(isServiceApproval({ ...approval, reason: "Needs network" })).toBe(false);
    expect(isServiceApproval({ ...approval, requestKind: "command" })).toBe(false);
  });

  it("lists each argument and keeps nested values readable", () => {
    expect(serviceCall('create_refund {"amount":4200,"reason":"a b","meta":{"id":1}}')).toEqual({
      tool: "create_refund",
      rows: [
        ["amount", "4200"],
        ["reason", "a b"],
        ["meta", '{\n  "id": 1\n}'],
      ],
    });
  });

  it("shows arguments it cannot read as they came", () => {
    expect(serviceCall("update_page {broken")).toEqual({
      tool: "update_page",
      rows: [],
      raw: "{broken",
    });
    expect(serviceCall("list_all {}")).toEqual({ tool: "list_all", rows: [] });
    expect(serviceCall("list_all")).toEqual({ tool: "list_all", rows: [] });
  });
});
