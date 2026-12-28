import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { vibeBossEnvironment } from "../../state/vibeboss";

/** Reads a project's memory again: its files, its update log and the file on screen. */
export function refreshProjectMemory(
  registry: Pick<AtomRegistry.AtomRegistry, "refresh">,
  target: {
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
    readonly path?: string | undefined;
  },
): void {
  const { environmentId, projectId, path } = target;
  registry.refresh(vibeBossEnvironment.memory({ environmentId, input: { projectId } }));
  registry.refresh(vibeBossEnvironment.memoryLog({ environmentId, input: { projectId } }));
  if (path !== undefined) {
    registry.refresh(vibeBossEnvironment.readMemory({ environmentId, input: { projectId, path } }));
  }
}
