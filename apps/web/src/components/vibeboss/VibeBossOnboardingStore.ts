import { create } from "zustand";

import { ensureClientSettingsHydrated, persistClientSettingsUpdate } from "../../hooks/useSettings";

/** Whether the quick-start comic is open, and which chapter it opened on. */
interface OnboardingState {
  readonly open: boolean;
  readonly startChapter: number;
  /** Bumped on every open, so a replay starts from a fresh reader. */
  readonly session: number;
}

export const useOnboardingStore = create<OnboardingState>(() => ({
  open: false,
  startChapter: 0,
  session: 0,
}));

export function openOnboarding(options: { readonly chapter?: number } = {}) {
  useOnboardingStore.setState((state) => ({
    open: true,
    startChapter: options.chapter ?? 0,
    session: state.session + 1,
  }));
}

export function closeOnboarding() {
  useOnboardingStore.setState({ open: false });
}

export async function completeOnboarding(): Promise<void> {
  await ensureClientSettingsHydrated();
  const onboardingCompletedAt = new Date().toISOString();
  await persistClientSettingsUpdate((current) => ({ ...current, onboardingCompletedAt }));
}
