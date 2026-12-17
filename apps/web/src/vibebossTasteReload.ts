// VibeBoss: after a pitfall memory write in settings, both lists and the details of every entry it
// touched read again, including a related entry whose panel is not open.
import { RegistryContext } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { useContext } from "react";

import { vibeBossEnvironment } from "./state/vibeboss";

/** Reads both lists and the named entries' details again after a write. */
export function useTasteReload(environmentId: EnvironmentId) {
  const registry = useContext(RegistryContext);
  return (ids: ReadonlyArray<string>) => {
    registry.refresh(
      vibeBossEnvironment.tasteList({ environmentId, input: { includeUnclassified: true } }),
    );
    registry.refresh(
      vibeBossEnvironment.tasteList({
        environmentId,
        input: { includeUnclassified: true, filter: "superseded" },
      }),
    );
    for (const id of ids) {
      registry.refresh(vibeBossEnvironment.tasteDetail({ environmentId, input: { id } }));
    }
  };
}
