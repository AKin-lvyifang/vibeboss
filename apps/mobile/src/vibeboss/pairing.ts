import type { WorkspaceConnectionState } from "../state/workspaceModel";

export function needsInitialPairing(state: WorkspaceConnectionState) {
  return !state.isLoadingConnections && !state.hasConnections;
}

export function readVibeBossPairingLink(value: string): string | null {
  try {
    const url = new URL(value);
    // Older desktop builds still wrap the QR payload in the original scheme.
    const legacy =
      url.protocol === "t3code:" &&
      url.host === "pair" &&
      (url.pathname === "" || url.pathname === "/");
    if (!legacy && !/^vibeboss(?:-dev|-preview)?:$/.test(url.protocol)) return null;
    return url.searchParams.get("pairingUrl")?.trim() || null;
  } catch {
    return null;
  }
}
