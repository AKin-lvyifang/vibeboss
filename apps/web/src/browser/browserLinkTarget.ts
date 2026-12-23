import {
  AuthPreviewOperateScope,
  type BrowserLinkTarget,
  type ScopedThreadRef,
} from "@t3tools/contracts";

import { ensureClientSettingsHydrated, getClientSettings } from "~/hooks/useSettings";
import { readEnvironmentScope } from "~/state/session";
import { isPreviewAvailableFor } from "./previewRuntime";
import { isWebUrl } from "@t3tools/shared/url";

export { isWebUrl };

export interface ResolveLinkTargetInput {
  readonly url: string;
  readonly event: {
    readonly metaKey: boolean;
    readonly ctrlKey: boolean;
    readonly shiftKey?: boolean | undefined;
    readonly altKey?: boolean | undefined;
    readonly button?: number | undefined;
  };
  readonly preference: BrowserLinkTarget;
  readonly canOpenInApp: boolean;
}

function forcesSystemBrowser(event: ResolveLinkTargetInput["event"]): boolean {
  return (
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey === true ||
    event.altKey === true ||
    event.button === 1
  );
}

export function resolveLinkTarget(input: ResolveLinkTargetInput): BrowserLinkTarget {
  if (forcesSystemBrowser(input.event)) return "system";
  if (input.preference !== "app") return "system";
  if (!input.canOpenInApp) return "system";
  if (!isWebUrl(input.url)) return "system";
  return "app";
}

/** Where a chat link to a local HTML or PDF file opens, under `browserFileLinkTarget`. */
export function resolveFileLinkTarget(
  input: Omit<ResolveLinkTargetInput, "url">,
): BrowserLinkTarget {
  if (forcesSystemBrowser(input.event)) return "system";
  if (input.preference !== "app") return "system";
  if (!input.canOpenInApp) return "system";
  return "app";
}

/** Before hydration, the default "system" would ignore a saved "app" link target. */
export async function resolveBrowserLinkTargetPreference(): Promise<BrowserLinkTarget> {
  await ensureClientSettingsHydrated();
  return getClientSettings().browserLinkTarget;
}

export function canOpenLinksInApp(threadRef: ScopedThreadRef | null | undefined): boolean {
  return (
    threadRef != null &&
    readEnvironmentScope(threadRef.environmentId, AuthPreviewOperateScope) &&
    isPreviewAvailableFor(threadRef.environmentId)
  );
}
