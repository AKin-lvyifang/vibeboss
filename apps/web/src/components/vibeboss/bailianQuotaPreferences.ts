import * as Schema from "effect/Schema";

import { getLocalStorageItem, setLocalStorageItem } from "../../hooks/useLocalStorage";

const STORAGE_KEY = "vibeboss:bailian-quota-preferences:v1";
const BailianQuotaPreferencesSchema = Schema.Struct({
  enabled: Schema.Boolean,
});
export type BailianQuotaPreferences = typeof BailianQuotaPreferencesSchema.Type;

const DEFAULT_PREFERENCES: BailianQuotaPreferences = { enabled: false };

export function readBailianQuotaPreferences(): BailianQuotaPreferences {
  try {
    return getLocalStorageItem(STORAGE_KEY, BailianQuotaPreferencesSchema) ?? DEFAULT_PREFERENCES;
  } catch (error) {
    console.error("Could not read Bailian quota preferences.", error);
    return DEFAULT_PREFERENCES;
  }
}

export function saveBailianQuotaPreferences(preferences: BailianQuotaPreferences): void {
  try {
    setLocalStorageItem(STORAGE_KEY, preferences, BailianQuotaPreferencesSchema);
  } catch (error) {
    console.error("Could not save Bailian quota preferences.", error);
  }
}
