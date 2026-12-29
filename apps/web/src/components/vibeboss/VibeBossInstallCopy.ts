import type { ProviderInstallState } from "@t3tools/contracts/providerSetup";
import {
  ANTIGRAVITY_DOWNLOAD_ERROR,
  NPM_DISK_FULL_ERROR,
  NPM_REGISTRIES_ERROR,
} from "@t3tools/shared/vendorCliInstall";
import type { useGT } from "gt-react";

export function deepSeekInstallHint(gt: ReturnType<typeof useGT>) {
  return gt`Installing about 200 MB. This may take a few minutes.`;
}

export function installProblemText(
  problem: Pick<ProviderInstallState, "message" | "requiredNodeVersion" | "failureReason">,
  gt: ReturnType<typeof useGT>,
) {
  if (problem.requiredNodeVersion) {
    return gt`This agent requires Node.js ${{ range: problem.requiredNodeVersion }}. Install a compatible version and try again.`;
  }
  if (problem.message === ANTIGRAVITY_DOWNLOAD_ERROR) {
    return gt`Could not download Antigravity. Use a network or proxy that can reach Google, then try again.`;
  }
  if (problem.failureReason === "permission_denied") {
    return gt`The installer was not allowed to write its files. Check the folder permissions, then try again.`;
  }
  if (problem.failureReason === "missing_node_or_npm") {
    return gt`This computer needs Node.js (with npm) first. Install Node.js, then try again.`;
  }
  if (problem.message === NPM_DISK_FULL_ERROR) {
    return gt`The file could not be saved on this computer. Check its free disk space.`;
  }
  if (problem.message === NPM_REGISTRIES_ERROR) {
    return gt`Installation failed with both npm registries. Check the network or proxy, then try again.`;
  }
  if (problem.failureReason === "network_timeout") {
    return gt`The download timed out. Check the network or proxy, then try again.`;
  }
  return null;
}
