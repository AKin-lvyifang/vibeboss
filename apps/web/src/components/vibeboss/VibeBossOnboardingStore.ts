import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { VibeBossOnboardingRole } from "@t3tools/contracts/vibeboss";
import { create } from "zustand";

import { ensureClientSettingsHydrated, persistClientSettingsUpdate } from "../../hooks/useSettings";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { primaryServerConfigAtom, serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";

export type OnboardingScreen = "book" | "offer" | "task";

export type OnboardingSkillGroupKey = "fdesign" | "video" | "doc" | "lark";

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

/** Pending rule sync failure from manual or automatic chapter-2 team initialization. */
export interface OnboardingTeamSyncIssue {
  readonly environmentId: EnvironmentId;
  readonly kind: "syncFailed" | "partial";
  readonly version: string;
  readonly files: ReadonlyArray<string>;
}

/** Uncommitted choices kept across Back-to-comic and Settings round-trips within one guide run. */
export interface OnboardingDrafts {
  readonly installPicked: ReadonlyArray<string> | null;
  readonly installAddingMore: boolean;
  readonly teamLeadChoice: string | null;
  readonly teamRoleChoices: Readonly<Record<string, VibeBossOnboardingRole>>;
  readonly githubAccountChoice: "login" | "new";
  readonly skillsPicked: ReadonlyArray<OnboardingSkillGroupKey> | null;
  readonly memoryModelChoice: string | null;
  readonly projectPicked: boolean;
  readonly projectFolderName: string | null;
  readonly projectExistingFolder: string | null;
}

const INITIAL_DRAFTS: OnboardingDrafts = {
  installPicked: null,
  installAddingMore: false,
  teamLeadChoice: null,
  teamRoleChoices: {},
  githubAccountChoice: "login",
  skillsPicked: null,
  memoryModelChoice: null,
  projectPicked: false,
  projectFolderName: null,
  projectExistingFolder: null,
};

/** Whether the quick-start comic is open, where it opened, and what it did on this computer. */
interface OnboardingState {
  readonly firstRunDecided: boolean;
  readonly open: boolean;
  readonly pendingAgentBinding: boolean;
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
  /** Rule sync failure surfaced both inside chapter 2 and outside it until retried or dismissed. */
  readonly teamSyncIssue: OnboardingTeamSyncIssue | null;
  /** True while chapter 2's action page is mounted, so the corner dock does not duplicate it. */
  readonly viewingTeamTask: boolean;
  /** Text generator IDs already present when leaving chapter 5 for Settings. */
  readonly memoryGeneratorBaseline: ReadonlyArray<ProviderInstanceId> | null;
  readonly drafts: OnboardingDrafts;
}

export const useOnboardingStore = create<OnboardingState>(() => ({
  firstRunDecided: false,
  open: false,
  pendingAgentBinding: false,
  startChapter: 0,
  startScreen: "book",
  advanced: null,
  session: 0,
  environmentId: null,
  installs: [],
  installedIds: [],
  returnTo: null,
  teamSettled: false,
  teamSyncIssue: null,
  viewingTeamTask: false,
  memoryGeneratorBaseline: null,
  drafts: INITIAL_DRAFTS,
}));

const primaryEnvironmentId = () =>
  appAtomRegistry.get(primaryServerConfigAtom)?.environment.environmentId ?? null;

export function openOnboarding(
  options: { readonly chapter?: number; readonly firstRun?: boolean } = {},
) {
  const environmentId = primaryEnvironmentId();
  useOnboardingStore.setState((state) => ({
    open: true,
    pendingAgentBinding: options.firstRun === true,
    startChapter: options.chapter ?? 0,
    startScreen: "book",
    advanced: null,
    session: state.session + 1,
    environmentId,
    ...(environmentId === state.environmentId ? {} : { installs: [], installedIds: [] }),
    returnTo: null,
    teamSettled: false,
    // Keep an unresolved rule sync failure across Replay on the same environment until sync succeeds.
    teamSyncIssue:
      state.teamSyncIssue?.environmentId === environmentId ? state.teamSyncIssue : null,
    viewingTeamTask: false,
    memoryGeneratorBaseline: null,
    drafts: INITIAL_DRAFTS,
  }));
}

// The gate marks the guide seen when it opens. Only that first run can bind agents.
export function bindOnboardingAgents() {
  const { pendingAgentBinding, environmentId } = useOnboardingStore.getState();
  if (!pendingAgentBinding || !environmentId) return;
  useOnboardingStore.setState({ pendingAgentBinding: false });
  if (!readEnvironmentScope(environmentId, AuthProvidersManageScope)) return;
  void runAtomCommand(
    appAtomRegistry,
    serverEnvironment.refreshProviders,
    { environmentId, input: { bindOnboardingAgents: true } },
    { reportFailure: false, reportDefect: false },
  );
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

export function setOnboardingTeamSyncIssue(issue: OnboardingTeamSyncIssue | null) {
  useOnboardingStore.setState({ teamSyncIssue: issue });
}

export function setViewingTeamTask(viewingTeamTask: boolean) {
  useOnboardingStore.setState({ viewingTeamTask });
}

export function setMemoryGeneratorBaseline(
  memoryGeneratorBaseline: ReadonlyArray<ProviderInstanceId> | null,
) {
  useOnboardingStore.setState({ memoryGeneratorBaseline });
}

export function updateOnboardingDrafts(patch: Partial<OnboardingDrafts>) {
  useOnboardingStore.setState((state) => ({
    drafts: { ...state.drafts, ...patch },
  }));
}

export async function completeOnboarding(): Promise<void> {
  await ensureClientSettingsHydrated();
  const onboardingCompletedAt = new Date().toISOString();
  await persistClientSettingsUpdate((current) => ({ ...current, onboardingCompletedAt }));
}
