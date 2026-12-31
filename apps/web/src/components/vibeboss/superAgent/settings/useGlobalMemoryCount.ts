import { vibeBossEnvironment } from "~/rpc/vibeboss";
import { useEnvironmentQuery } from "~/state/query";
import { useSuperAgentComputers } from "../superAgentState";

/** How many sentences the Super Agent remembers. Null while that is not known. */
export function useGlobalMemoryCount(): number | null {
  const { settingsComputer: computer } = useSuperAgentComputers();
  const profile = useEnvironmentQuery(
    computer?.status !== "online" || computer.outdated
      ? null
      : vibeBossEnvironment.superAgent.profile({
          environmentId: computer.environmentId,
          input: {},
        }),
  );
  const chapters = profile.data?.chapters;
  return chapters === undefined
    ? null
    : chapters.manner.length + chapters.about.length + chapters.story.length;
}
