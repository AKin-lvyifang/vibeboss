import type { PluginListing } from "@t3tools/contracts/vibebossPlugins";
import type { ServiceInstalled, ServiceListing } from "@t3tools/contracts/vibebossServicePlugins";
import type { useGT } from "gt-react";
import { isElectron } from "../../../env";
import { installRestriction } from "./installRestriction";

export type SignInKind = "none" | "login" | "key";

export const isService = (plugin: PluginListing | ServiceListing): plugin is ServiceListing =>
  "auth" in plugin;

export function signInKind(plugin: PluginListing | ServiceListing): SignInKind {
  if (!isService(plugin) || plugin.auth.type === "none") return "none";
  return plugin.auth.type === "key" ? "key" : "login";
}

/** Only the desktop app may start a program on the computer; the environment refuses the rest. */
export const desktopOnly = (plugin: ServiceListing) =>
  plugin.connection.type === "stdio" && !isElectron;

/** What an installed service still needs from the user before an agent can use it. */
export function pendingSignIn({ plugin, status }: ServiceInstalled) {
  const kind = signInKind(plugin);
  if (kind === "none" || status === "missing-program" || status === "unavailable") return;
  return status === "signed-in" || status === "key-saved" ? undefined : kind;
}

/** The GitHub plugin has no sign-in of its own: it uses the one in source control settings. */
export const usesGitHub = ({ auth }: ServiceListing) => auth.type === "github";

export const hasSignIn = (entry: ServiceInstalled) =>
  entry.hasKey || entry.status === "signed-in" || entry.status === "expired";

export const hostOf = (url: string) => (URL.canParse(url) ? new URL(url).hostname : url);

export const programOf = (command: "npx" | "uvx") =>
  command === "npx"
    ? { name: "Node.js", url: "https://nodejs.org/" }
    : { name: "uv", url: "https://docs.astral.sh/uv/getting-started/installation/" };

export const reasonOf = (error: unknown) =>
  error && typeof error === "object" && "reason" in error ? error.reason : undefined;

const tagOf = (error: unknown) =>
  error && typeof error === "object" && "_tag" in error ? error._tag : undefined;

export function serviceErrorText(error: unknown, gt: ReturnType<typeof useGT>): string {
  const restriction = installRestriction(error, "plugin", gt);
  if (restriction) return restriction;
  // Only a sign-in is denied by the service; the environment denies everything else.
  const denied = reasonOf(error) === "denied" && tagOf(error) === "PluginError";
  if (denied || tagOf(error) === "EnvironmentAuthorizationError")
    return gt`This connection does not have permission to perform this action.`;
  switch (reasonOf(error)) {
    case "not_implemented":
      return gt`This version cannot sign in to plugins yet. Update VibeBoss and try again.`;
    case "port_busy":
      return gt`Another program is using the sign-in port. Close it and try again.`;
    case "invalid_key":
      return gt`Invalid key. Copy the full key again and retry.`;
    case "invalid_input":
      return gt`Invalid input. Check it and try again.`;
    case "expired":
      return gt`The sign-in timed out. Please sign in again.`;
    case "denied":
      return gt`Access was denied. Sign in again and approve it.`;
    case "unavailable":
      return gt`The service is unavailable right now. Try again later.`;
    case "failed":
      return gt`The service did not complete the request. Please try again.`;
    case "offline":
      return gt`Unable to connect to the community right now.`;
    case "changed":
      return gt`The plugin changed. Review the new version and try again.`;
    case "blocked":
      return gt`This plugin has been blocked.`;
    case "not_found":
      return gt`The plugin is no longer installed. Reinstall it from the community.`;
    case "write_failed":
      return gt`Settings could not be saved. Check disk space and write permissions.`;
    default:
      return gt`Something went wrong. Please try again.`;
  }
}
