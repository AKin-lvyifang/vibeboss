import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";

import { readLocalStorageValue, useLocalStorage } from "../../hooks/useLocalStorage";
import { toastManager } from "../ui/toast";

const ARK_KEY = "vibeboss:ark-quota-environments:v1";
const STORAGE_KEY = "vibeboss:bailian-quota-environments:v2";
const LEGACY_KEY = "vibeboss:bailian-quota-preferences:v1";
const legacyPreference = Schema.Struct({ enabled: Schema.Boolean });
const enabledIds = Schema.NullOr(Schema.Array(EnvironmentId));

export function useCliQuotaPreferences(
  source: "bailian" | "ark",
  readers: ReadonlySet<EnvironmentId>,
) {
  const key = source === "ark" ? ARK_KEY : STORAGE_KEY;
  const gt = useGT();
  const [saved, setEnabled] = useLocalStorage(key, null, enabledIds);
  // In 0.1.106 a single opt-in covered every connected computer with read access.
  const enabled =
    saved ??
    (source === "bailian" &&
    readLocalStorageValue(LEGACY_KEY, { enabled: false }, legacyPreference).enabled
      ? [...readers]
      : []);

  function save(choices: ReadonlyMap<EnvironmentId, boolean> = new Map()) {
    if (saved !== null && choices.size === 0) return;
    setEnabled((current) => {
      const next = new Set(current ?? enabled);
      for (const [id, allowed] of choices) {
        if (allowed) next.add(id);
        else next.delete(id);
      }
      return [...next];
    });
    const stored = readLocalStorageValue(key, null, enabledIds);
    if (stored === null || [...choices].some(([id, allowed]) => stored.includes(id) !== allowed)) {
      toastManager.add({ type: "error", title: gt`Could not save usage access` });
    }
  }

  return { enabled, save, answered: saved !== null };
}
