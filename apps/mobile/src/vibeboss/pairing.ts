import type { WorkspaceConnectionState } from "../state/workspaceModel";

export function needsInitialPairing(state: WorkspaceConnectionState) {
  return !state.isLoadingConnections && !state.hasConnections;
}

export function readVibeBossPairingLink(value: string): string | null {
  try {
    const url = new URL(value);
    // Older desktop builds still wrap the QR payload in the original scheme.
    const legacy =
      /^t3(?:code(?:-dev|-preview)?|nitro(?:-dev)?):$/.test(url.protocol) &&
      url.host === "pair" &&
      (url.pathname === "" || url.pathname === "/");
    if (!legacy && !/^vibeboss(?:-dev|-preview)?:$/.test(url.protocol)) return null;
    return url.searchParams.get("pairingUrl")?.trim() || null;
  } catch {
    return null;
  }
}
