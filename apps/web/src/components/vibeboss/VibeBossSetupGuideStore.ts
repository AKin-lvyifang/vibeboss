import type { EnvironmentId } from "@t3tools/contracts";
import { create } from "zustand";

/**
 * The setup guide's state for this app session. It lives above the routes, so the guide can hide
 * while Settings is open and come back to the agent it sent the user to.
 */
interface SetupGuideState {
  readonly open: boolean;
  readonly environmentId: EnvironmentId | null;
  /** The focused agent: an instance id, or `preset:<id>` for a preset not yet added. */
  readonly focusKey: string | null;
  /** Set while Settings is open from the guide; leaving Settings brings the guide back. */
  readonly awaitingSettings: boolean;
  /** Set on return from Settings until the guide has re-checked the agent. */
  readonly pendingRecheck: boolean;
  /** The first-run gate or the startup check opened it; finishing marks onboarding complete. */
  readonly firstRun: boolean;
  /** A focus key whose install starts by itself once the server can install it. */
  readonly autoInstall: string | null;
}

export const useSetupGuideStore = create<SetupGuideState>(() => ({
  open: false,
  environmentId: null,
  focusKey: null,
  awaitingSettings: false,
  pendingRecheck: false,
  firstRun: false,
  autoInstall: null,
}));

export function openSetupGuide(options: {
  readonly environmentId?: EnvironmentId | null;
  readonly firstRun?: boolean;
}) {
  useSetupGuideStore.setState((state) =>
    // Opening it again (the first-run gate re-runs as settings change) must not drop the user's place.
    state.open
      ? { firstRun: state.firstRun || options.firstRun === true }
      : {
          open: true,
          focusKey: null,
          awaitingSettings: false,
          environmentId: options.environmentId ?? state.environmentId,
          firstRun: state.firstRun || options.firstRun === true,
        },
  );
}

export function closeSetupGuide() {
  useSetupGuideStore.setState({
    open: false,
    focusKey: null,
    awaitingSettings: false,
    autoInstall: null,
  });
}

export function focusSetupGuide(focusKey: string | null, options: { autoInstall?: boolean } = {}) {
  useSetupGuideStore.setState({
    focusKey,
    autoInstall: options.autoInstall === true ? focusKey : null,
  });
}

export function clearSetupGuideAutoInstall() {
  useSetupGuideStore.setState({ autoInstall: null });
}

/** Hides the guide while Settings shows one agent; `returnFromSettings` brings it back there. */
export function leaveSetupGuideForSettings(environmentId: EnvironmentId, focusKey: string) {
  useSetupGuideStore.setState({ environmentId, focusKey, awaitingSettings: true });
}

export function returnFromSettings() {
  useSetupGuideStore.setState((state) =>
    state.awaitingSettings ? { awaitingSettings: false, pendingRecheck: true } : state,
  );
}

export function finishRecheck() {
  useSetupGuideStore.setState({ pendingRecheck: false });
}
