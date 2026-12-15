import { useGT, useMessages } from "gt-react-native";
import { Platform } from "react-native";

import type { useWorkspaceTabs } from "../features/layout/workspace/WorkspaceTabsContext";
import { WORKSPACE_TAB_LABELS } from "../features/layout/workspace/navigation-tabs";
import type { WorkspaceTab } from "../features/layout/workspace/workspace-tabs-state";
import { useWorkspaceConnectionState } from "../state/workspace";
import { needsInitialPairing } from "./pairing";
import { VibeBossHeader } from "./VibeBossHeader";

export function useVibeBossWorkspaceHeader(
  workspace: NonNullable<ReturnType<typeof useWorkspaceTabs>>,
  enabled: readonly WorkspaceTab[],
  headerOnly: boolean,
) {
  const gt = useGT();
  const m = useMessages();
  const connections = useWorkspaceConnectionState();
  const { settingsOpen, state } = workspace;
  const home = !settingsOpen && enabled.length > 0 && state.selectedTab === "threads";
  const title = settingsOpen
    ? gt`Settings`
    : !enabled.length
      ? gt({ context: "screen title when every navigation tab is hidden" })`Navigation`
      : home && needsInitialPairing(connections)
        ? gt`Connect computer`
        : m(WORKSPACE_TAB_LABELS[state.selectedTab]);
  return {
    title,
    backdrop: Platform.OS === "ios" && home && !headerOnly ? <VibeBossHeader /> : null,
  };
}
