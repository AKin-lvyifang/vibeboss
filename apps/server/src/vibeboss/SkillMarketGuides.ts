import type { MarketBuiltinId } from "@t3tools/contracts/vibebossMarket";
import bundled from "./builtinSkills.json" with { type: "json" };

const guides: Readonly<Record<string, Readonly<Record<string, string>>>> = bundled;
export function readGuide(id: MarketBuiltinId) {
  const guide = guides[id];
  const main = guide?.["SKILL.md"];
  if (!main) return undefined;
  const reference = guide?.["references/写法.md"];
  return reference ? main + "\n\n## references/写法.md\n\n" + reference : main;
}

export const availableGuides = (
  ["vibeboss-create-skill", "vibeboss-create-plugin"] as const
).filter((id) => !!readGuide(id));
