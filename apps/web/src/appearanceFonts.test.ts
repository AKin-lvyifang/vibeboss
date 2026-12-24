import { MAX_CODE_FONT_SIZE } from "@t3tools/contracts/settings";
import { expect, it } from "vite-plus/test";

import { codeLineHeight } from "./appearanceFonts";

it("keeps the default row height and grows it with large code sizes", () => {
  expect(codeLineHeight(13)).toBe(20);
  expect(codeLineHeight(14)).toBe(20);
  expect(codeLineHeight(18)).toBe(25);
  expect(codeLineHeight(MAX_CODE_FONT_SIZE)).toBe(34);
});
