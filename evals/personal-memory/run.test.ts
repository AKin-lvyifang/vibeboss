import { expect, it } from "vite-plus/test";
import { passes } from "./cases.ts";

it("requires the personal facts and rejects collaboration rules alongside them", () => {
  const person = "- 阿榆每周六观鸟。";
  expect(passes("person", person)).toBe(true);
  expect(passes("person", person + "\n- 由蓝鹊接单。")).toBe(false);
  expect(passes("person", "- 周六观鸟。")).toBe(false);
  expect(passes("person", null)).toBe(false);
  expect(passes("none", person)).toBe(false);
  expect(passes("none", null)).toBe(true);
});
