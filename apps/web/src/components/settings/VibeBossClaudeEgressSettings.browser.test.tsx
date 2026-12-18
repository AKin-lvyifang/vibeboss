import type { EgressIpv6Check } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { render } from "../../../test/render";
import { EgressIpv6Line } from "./VibeBossClaudeEgressSettings";

const FIX = "Let your proxy app take over IPv6";
const trace = (ip: string, loc: string) => ({ ip, loc, colo: "FRA" });

const cases: ReadonlyArray<{ ipv6: EgressIpv6Check; text: string; bad: boolean }> = [
  {
    ipv6: { status: "proxied" },
    text: "Uses the proxy; this computer's IPv6 is not checked separately",
    bad: false,
  },
  { ipv6: { status: "none" }, text: "This computer has no public IPv6", bad: false },
  {
    ipv6: { status: "unreachable", error: "ENETUNREACH" },
    text: "This computer has IPv6, but it can't connect out",
    bad: false,
  },
  {
    ipv6: { status: "unknown", stage: "route", error: "no route" },
    text: "This computer has IPv6; the route can't be confirmed",
    bad: false,
  },
  {
    ipv6: { status: "unknown", stage: "echo", error: "bad reply" },
    text: "This computer has IPv6; the egress can't be confirmed",
    bad: true,
  },
  {
    ipv6: { status: "ok", data: trace("2a01:4f8::1", "DE"), risk: "none" },
    text: "2a01:4f8::1 · Germany",
    bad: false,
  },
  {
    ipv6: { status: "ok", data: trace("240e:3b4::1f", "CN"), risk: "unsupported_region" },
    text: "240e:3b4::1f · China · Bypasses the proxy",
    bad: true,
  },
];

it.each(cases)("shows the IPv6 row: $text", async ({ ipv6, text, bad }) => {
  await using screen = await render(<EgressIpv6Line ipv6={ipv6} />);
  const row = screen.getByTestId("egress-ipv6");
  await expect.element(row).toBeVisible();
  const element = row.element();
  expect(element.textContent).toContain(`IPv6${text}`);
  expect(element.hasAttribute("data-bad")).toBe(bad);
  expect(element.querySelector(".text-destructive") !== null).toBe(bad);
  expect(element.textContent?.includes(FIX)).toBe(bad);
});
