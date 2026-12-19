import type { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import { create } from "zustand";

import { ensureClientSettingsHydrated, persistClientSettingsUpdate } from "../../hooks/useSettings";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { primaryServerConfigAtom } from "../../state/server";

export type OnboardingScreen = "book" | "offer" | "task";

/** An agent the guide started installing; its progress shows until it finishes. */
export interface OnboardingInstall {
  readonly instanceId: ProviderInstanceId;
  /** Which offered agent it is, so its row finds it. */
  readonly key: string;
  /** Doubao Work downloads through its own sign-in, not the provider installer. */
  readonly doubao: boolean;
  /** Set once startProviderInstall returns so stale terminal events from an earlier run are ignored. */
  readonly operationId?: string | null;
}

/** Whether the quick-start comic is open, where it opened, and what it did on this computer. */
interface OnboardingState {
  readonly open: boolean;
  readonly startChapter: number;
  readonly startScreen: OnboardingScreen;
  /** Whether the reader chose the advanced chapters, kept across a trip to Settings. */
  readonly advanced: boolean | null;
  /** Bumped on every open, so a replay starts from a fresh reader. */
  readonly session: number;
  /** Every step of one run acts on this environment, chosen when the guide opens. */
  readonly environmentId: EnvironmentId | null;
  /** The last install batch. Kept after the guide closes, so the corner progress stays. */
  readonly installs: ReadonlyArray<OnboardingInstall>;
  readonly installedIds: ReadonlyArray<ProviderInstanceId>;
  /** Set while the reader is away in Settings, so Settings offers the way back. */
  readonly returnTo: { readonly chapter: number; readonly screen: OnboardingScreen } | null;
  /** The team was confirmed or skipped in this run, so leaving chapter 2 does not skip again. */
  readonly teamSettled: boolean;
}

export const useOnboardingStore = create<OnboardingState>(() => ({
  open: false,
  startChapter: 0,
  startScreen: "book",
  advanced: null,
  session: 0,
  environmentId: null,
  installs: [],
  installedIds: [],
  returnTo: null,
  teamSettled: false,
}));

const primaryEnvironmentId = () =>
  appAtomRegistry.get(primaryServerConfigAtom)?.environment.environmentId ?? null;

export function openOnboarding(options: { readonly chapter?: number } = {}) {
  const environmentId = primaryEnvironmentId();
  useOnboardingStore.setState((state) => ({
    open: true,
    startChapter: options.chapter ?? 0,
    startScreen: "book",
    advanced: null,
    session: state.session + 1,
    environmentId,
    ...(environmentId === state.environmentId ? {} : { installs: [], installedIds: [] }),
    returnTo: null,
    teamSettled: false,
  }));
}

export function bindOnboardingEnvironment(environmentId: EnvironmentId) {
  useOnboardingStore.setState((state) =>
    state.environmentId !== null ? state : { environmentId },
  );
}

export function closeOnboarding() {
  useOnboardingStore.setState({ open: false, returnTo: null });
}

/** Hides the guide while the reader changes a setting; Settings shows the way back. */
export function leaveOnboardingForSettings(
  chapter: number,
  screen: OnboardingScreen,
  advanced: boolean | null,
) {
  useOnboardingStore.setState({ open: false, returnTo: { chapter, screen }, advanced });
}

/** Reopens the guide where the reader left it for Settings, in the same run. */
export function returnToOnboarding() {
  useOnboardingStore.setState((state) =>
    state.returnTo === null
      ? state
      : {
          open: true,
          startChapter: state.returnTo.chapter,
          startScreen: state.returnTo.screen,
          session: state.session + 1,
          returnTo: null,
        },
  );
}

export function trackOnboardingInstalls(installs: ReadonlyArray<OnboardingInstall>) {
  useOnboardingStore.setState({ installs });
}

export function markOnboardingInstalled(instanceId: ProviderInstanceId) {
  useOnboardingStore.setState((state) =>
    state.installedIds.includes(instanceId)
      ? state
      : { installedIds: [...state.installedIds, instanceId] },
  );
}

export function settleOnboardingTeam() {
  useOnboardingStore.setState({ teamSettled: true });
}

export async function completeOnboarding(): Promise<void> {
  await ensureClientSettingsHydrated();
  const onboardingCompletedAt = new Date().toISOString();
  await persistClientSettingsUpdate((current) => ({ ...current, onboardingCompletedAt }));
}
