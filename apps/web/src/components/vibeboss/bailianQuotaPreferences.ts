import { EnvironmentId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";

import { readLocalStorageValue, useLocalStorage } from "../../hooks/useLocalStorage";
import { toastManager } from "../ui/toast";

const STORAGE_KEY = "vibeboss:bailian-quota-environments:v2";
const enabledIds = Schema.Array(EnvironmentId);

export function useBailianQuotaPreferences() {
  const gt = useGT();
  const [enabled, setEnabled] = useLocalStorage(STORAGE_KEY, [], enabledIds);

  function save(choices: ReadonlyMap<EnvironmentId, boolean>) {
    setEnabled((current) => {
      const next = new Set(current);
      for (const [id, allowed] of choices) {
        if (allowed) next.add(id);
        else next.delete(id);
      }
      return [...next];
    });
    const stored = readLocalStorageValue(STORAGE_KEY, [], enabledIds);
    if ([...choices].some(([id, allowed]) => stored.includes(id) !== allowed)) {
      toastManager.add({ type: "error", title: gt`Could not save usage access` });
    }
  }

  return { enabled, save };
}
