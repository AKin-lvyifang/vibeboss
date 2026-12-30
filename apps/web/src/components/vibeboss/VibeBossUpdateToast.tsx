import { managedUpdatesDenial } from "@t3tools/client-runtime/contract-labels";
import * as Schema from "effect/Schema";
import { useGT, useMessages } from "gt-react";
import { useEffect, useRef } from "react";

import { APP_BASE_NAME } from "../../branding";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useDesktopUpdateState } from "../../state/desktopUpdate";
import { usePrimaryManagedPolicy } from "../../state/managedPolicy";
import {
  getDesktopUpdateReleaseUrl,
  resolveDesktopUpdateButtonAction,
} from "../desktopUpdate.logic";
import { ReleaseNotesLink, showDesktopUpdateDownloadedToast } from "../desktopUpdate.toast";
import { downloadLocalUpdate, manualUpdateDownloadCount } from "../sidebar/SidebarUpdatePill";
import { stackedThreadToast, toastManager } from "../ui/toast";

interface UpdateToast {
  readonly id: string;
  readonly version: string;
  readonly manualDownloadsAtOpen: number;
}

function closeUpdateToast(active: { current: UpdateToast | null }) {
  const toast = active.current;
  if (!toast) return;
  active.current = null;
  toastManager.close(toast.id);
}

export function VibeBossUpdateToast() {
  const state = useDesktopUpdateState();
  const gt = useGT();
  const m = useMessages();
  const denied = managedUpdatesDenial(usePrimaryManagedPolicy(), m);
  const [dismissed, dismiss] = useLocalStorage("vibeboss:dismissed-update", "", Schema.String);
  const active = useRef<UpdateToast | null>(null);
  const failedVersion = useRef<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep one imperative toast in sync with the desktop updater, including downloads started in the sidebar.
  useEffect(() => {
    const bridge = window.desktopBridge;
    const current = active.current;
    if (!bridge || !state?.enabled || denied !== undefined) {
      closeUpdateToast(active);
      return;
    }
    if (state.status === "downloaded") {
      closeUpdateToast(active);
      if (current?.manualDownloadsAtOpen === manualUpdateDownloadCount) {
        showDesktopUpdateDownloadedToast(bridge, state, m);
      }
      return;
    }

    const version = state.availableVersion;
    // A failed download can return to "available". Leave retries to the sidebar this session.
    if (state.errorContext === "download") failedVersion.current = version;
    if (!version || version === dismissed || version === failedVersion.current) {
      closeUpdateToast(active);
      return;
    }
    const release = `${APP_BASE_NAME} ${version}`;
    if (state.status === "downloading") {
      if (!current) return;
      const percent = Math.floor(state.downloadPercent ?? 0);
      toastManager.update(
        current.id,
        stackedThreadToast({
          type: "loading",
          title: gt`Downloading update`,
          description: `${release} · ${percent}%`,
          data: { progress: percent },
          actionProps: { children: null },
        }),
      );
      return;
    }
    if (state.status !== "available" || resolveDesktopUpdateButtonAction(state) !== "download") {
      closeUpdateToast(active);
      return;
    }
    const releaseUrl = getDesktopUpdateReleaseUrl(version);
    const options = stackedThreadToast({
      type: "info",
      title: gt({ context: "desktop update notification title" })`Update available`,
      description: (
        <>
          {release}
          {releaseUrl ? (
            <ReleaseNotesLink
              shell={bridge}
              releaseUrl={releaseUrl}
              label={gt`Update release notes`}
            />
          ) : null}
        </>
      ),
      timeout: 0,
      actionProps: {
        children: gt({ context: "verb" })`Update`,
        onClick: async () => {
          const toast = active.current;
          const downloaded = await downloadLocalUpdate(bridge, { notifyDownloaded: true });
          if (!downloaded && active.current === toast) {
            failedVersion.current = version;
            closeUpdateToast(active);
          }
        },
      },
    });
    if (current?.version === version) {
      toastManager.update(current.id, options);
      return;
    }
    closeUpdateToast(active);
    const id = toastManager.add({
      ...options,
      onClose: () => {
        if (active.current?.id !== id) return;
        active.current = null;
        dismiss(version);
      },
    });
    active.current = {
      id,
      version,
      // An explicit download rechecks the feed and can replace the offered version.
      manualDownloadsAtOpen: current?.manualDownloadsAtOpen ?? manualUpdateDownloadCount,
    };
  }, [state, gt, m, denied, dismissed, dismiss]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- remove the toast when its desktop host unmounts.
  useEffect(() => () => closeUpdateToast(active), []);
  return null;
}
