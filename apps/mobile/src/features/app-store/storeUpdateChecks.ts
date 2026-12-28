import { createHourlyCheck } from "@t3tools/client-runtime/app-store";
import { VIBEBOSS_MOBILE_STORE_FEATURES } from "@t3tools/shared/VibeBossSettingsVisibility";

export function scheduleStoreUpdateChecks(lifecycle: {
  readonly check: () => Promise<void>;
  readonly whenLaunchSettled: () => Promise<void>;
  readonly subscribeAppActive: (listener: () => void) => () => void;
}): () => void {
  if (!VIBEBOSS_MOBILE_STORE_FEATURES) return () => {};
  const check = createHourlyCheck(lifecycle.check);
  const checkAfterLaunch = () => void lifecycle.whenLaunchSettled().then(check);
  checkAfterLaunch();
  return lifecycle.subscribeAppActive(checkAfterLaunch);
}
