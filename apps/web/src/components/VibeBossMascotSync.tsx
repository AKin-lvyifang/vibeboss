import { useAtomValue } from "@effect/atom-react";
import type { VibeBossMascot } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useEffect } from "react";

import { useUpdatePrimarySettings } from "../hooks/useSettings";
import { readLocalStorageValue, writeLocalStorageValue } from "../hooks/useLocalStorage";
import { usePrimaryEnvironment } from "../state/environments";
import { primaryServerConfigAtom } from "../state/server";
import {
  isDefaultMascot,
  type LocalMascot,
  shrinkMascotImage,
  useMascotLift,
  useMascotSide,
  useSplashImage,
  writeLocalMascot,
} from "../vibebossAppearance";

// The fingerprint of the mascot this device and the server last agreed on. It tells a change made
// here (push it) from one made on another device (take it).
const SYNCED_KEY = "vibeboss:mascot-synced";
const SyncedFingerprint = Schema.NullOr(Schema.String);
// The lift slider saves on every step; the server gets the value it settles on.
const PUSH_DELAY_MS = 800;

function fingerprint(mascot: LocalMascot | null): string {
  if (mascot === null) return "none";
  // FNV-1a over the image; the data URL is too large to keep a second copy in localStorage.
  let hash = 0x811c9dc5;
  const image = mascot.image ?? "";
  for (let index = 0; index < image.length; index += 1) {
    hash ^= image.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${mascot.side}:${mascot.lift}:${image.length}:${(hash >>> 0).toString(16)}`;
}

/**
 * Settings → Appearance saves the mascot in this browser, which the splash screen reads before the
 * app loads. This keeps that copy in step with the server's, so a phone shows the desktop's mascot.
 */
export function VibeBossMascotSync() {
  const config = useAtomValue(primaryServerConfigAtom);
  const loaded = config !== null;
  const server = config?.settings.vibebossMascot ?? null;
  const hasPrimary = usePrimaryEnvironment() !== null;
  const updateSettings = useUpdatePrimarySettings();
  const [image] = useSplashImage();
  const [side] = useMascotSide();
  const [lift] = useMascotLift();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Mirrors the server's mascot into localStorage, which the splash screen reads before React loads, and pushes local edits back.
  useEffect(() => {
    const local: LocalMascot = { image, side, lift };
    const localPrint = fingerprint(local);
    const serverPrint = fingerprint(server);
    if (!loaded || !hasPrimary || localPrint === serverPrint) {
      if (loaded && hasPrimary && server !== null) {
        writeLocalStorageValue(SYNCED_KEY, serverPrint, null, SyncedFingerprint);
      }
      return;
    }
    const synced = readLocalStorageValue(SYNCED_KEY, null, SyncedFingerprint);
    if (server !== null && serverPrint !== synced) {
      // Another device changed it since this one last agreed with the server.
      writeLocalMascot(server);
      writeLocalStorageValue(SYNCED_KEY, serverPrint, null, SyncedFingerprint);
      return;
    }
    // A device that never customized the mascot has nothing to share.
    if (server === null && isDefaultMascot(local)) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void shrinkMascotImage(local.image ?? "").then((shrunk) => {
        if (cancelled) return;
        const next: VibeBossMascot = { ...local, image: local.image === null ? null : shrunk };
        if (next.image !== local.image) writeLocalMascot(next);
        updateSettings(
          { vibebossMascot: next },
          {
            onSaved: () =>
              writeLocalStorageValue(SYNCED_KEY, fingerprint(next), null, SyncedFingerprint),
          },
        );
      });
    }, PUSH_DELAY_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [loaded, hasPrimary, image, side, lift, server, updateSettings]);

  return null;
}
