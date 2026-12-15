import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { File, Paths } from "expo-file-system";

import { mobilePreferencesAtom } from "../state/preferences";

export function useBrandPreferences() {
  const preferences = useAtomValue(mobilePreferencesAtom);
  return AsyncResult.isSuccess(preferences) ? preferences.value : undefined;
}

export function imageFile(name: string) {
  return new File(Paths.document, name);
}

export function savedImage(name?: string | null) {
  if (!name) return null;
  const file = imageFile(name);
  return file.exists ? { uri: file.uri } : null;
}
