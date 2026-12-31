import type { SuperAgentChapter, SuperAgentRobot } from "@t3tools/contracts/vibebossSuperAgent";
import { useGT } from "gt-react";

export function useRobotLabels(): Readonly<Record<SuperAgentRobot, string>> {
  const gt = useGT();
  return {
    crown: gt({ context: "a look for the pixel robot" })`Crown`,
    antenna: gt({ context: "a look for the pixel robot" })`Antenna`,
    headphones: gt({ context: "a look for the pixel robot" })`Headphones`,
    nightcap: gt({ context: "a look for the pixel robot" })`Nightcap`,
  };
}

export function useChapterLabels(): Readonly<Record<SuperAgentChapter, string>> {
  const gt = useGT();
  return {
    manner: gt({ context: "tab in the Super Agent's notebook, written in its voice" })`How I work`,
    about: gt({ context: "tab in the Super Agent's notebook, about the user" })`About you`,
    story: gt({
      context: "tab in the Super Agent's notebook, what the user and it did together",
    })`Our story`,
  };
}
