import { useAtomValue } from "@effect/atom-react";
import type { ServerSettings } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useEffect, useEffectEvent, useRef } from "react";

import { useUpdatePrimarySettings } from "../hooks/useSettings";
import { readLocalStorageValue, writeLocalStorageValue } from "../hooks/useLocalStorage";
import { usePrimaryEnvironment } from "../state/environments";
import { primaryServerConfigAtom } from "../state/server";
import {
  DEFAULT_MASCOT_LIFT,
  isSplashImageStored,
  type MascotSide,
  saveSharedSplashImage,
  shrinkMascotImage,
  useMascotLift,
  useMascotSide,
  useSplashImage,
} from "../vibebossAppearance";

const SyncedFingerprint = Schema.NullOr(Schema.String);
// The lift slider saves on every step; the server gets the value it settles on.
const PUSH_DELAY_MS = 800;

type MascotSettingKey = "vibebossMascotImage" | "vibebossMascotSide" | "vibebossMascotLift";

function fingerprint(value: string | number): string {
  if (typeof value === "number") return `n:${value}`;
  if (value.length < 64) return `s:${value}`;
  // FNV-1a: an image data URL is too large to keep a second copy in localStorage.
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `h:${value.length}:${(hash >>> 0).toString(16)}`;
}

/**
 * Keeps one mascot field in this browser in step with the server's. The fingerprint of the value
 * both last agreed on tells a change made here (push it) from one made elsewhere (take it); the
 * values this device sent and has not seen come back tell its own late echoes from other devices.
 */
function useSyncedMascotField<T extends string | number>(input: {
  readonly key: MascotSettingKey;
  readonly ready: boolean;
  readonly local: T;
  readonly server: T | null;
  readonly isDefault: boolean;
  readonly take: (value: T) => void;
  /** False when the browser had no room for the value and only this session has it. */
  readonly isStored?: (value: T) => boolean;
  readonly prepare?: (value: T) => Promise<T>;
}) {
  const { key, ready, local, server, isDefault } = input;
  const syncedKey = `vibeboss:mascot-synced:${key}`;
  const updateSettings = useUpdatePrimarySettings();
  const sent = useRef(new Set<string>());
  const sessionSynced = useRef<string | null>(null);
  const readSynced = () => readLocalStorageValue(syncedKey, null, SyncedFingerprint);
  const markSynced = (value: T) => {
    const print = fingerprint(value);
    // A saved fingerprint without its value would make the next launch read the missing value as an
    // edit made here and push it over the server's.
    if (input.isStored?.(value) ?? true) {
      writeLocalStorageValue(syncedKey, print, null, SyncedFingerprint);
    }
    sessionSynced.current = readSynced() === print ? null : print;
  };

  const take = useEffectEvent((value: T) => {
    sent.current.clear();
    input.take(value);
    markSynced(value);
  });
  const push = useEffectEvent((value: T, isCancelled: () => boolean) => {
    void (input.prepare ? input.prepare(value) : Promise.resolve(value)).then((prepared) => {
      if (isCancelled()) return;
      if (prepared !== value) input.take(prepared);
      const print = fingerprint(prepared);
      sent.current.add(print);
      // A failed save is not retried until the value changes again, so it reports once.
      updateSettings({ [key]: prepared }, { onFailed: () => sent.current.delete(print) });
    });
  });
  const agree = useEffectEvent((value: T) => {
    sent.current.delete(fingerprint(value));
    markSynced(value);
  });
  const lastSynced = useEffectEvent(() => sessionSynced.current ?? readSynced());
  const isOwnEcho = useEffectEvent((print: string) => sent.current.delete(print));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Mirrors the server's mascot into localStorage, which the splash screen and HUD read outside React, and pushes local edits back.
  useEffect(() => {
    if (!ready) return;
    const localPrint = fingerprint(local);
    const serverPrint = server === null ? null : fingerprint(server);
    if (server !== null && serverPrint === localPrint) {
      agree(server);
      return;
    }
    const synced = lastSynced();
    if (server !== null && serverPrint !== synced) {
      if (!isOwnEcho(serverPrint ?? "")) {
        take(server);
        return;
      }
      // This device's earlier save landed after a newer edit here (or a return to the old value):
      // keep the edit and send it. Taking another device's value clears `sent`, so a save of this
      // device that echoes after that is still taken from the server.
      agree(server);
    }
    // A device that never changed this field has nothing to share.
    if (server === null && isDefault) return;
    let cancelled = false;
    const timer = window.setTimeout(() => push(local, () => cancelled), PUSH_DELAY_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [ready, local, server, isDefault]);
}

function serverField<K extends MascotSettingKey>(
  settings: ServerSettings | undefined,
  key: K,
): ServerSettings[K] | null {
  return settings?.[key] ?? null;
}

/**
 * Settings → Appearance saves the mascot in this browser, where the splash screen reads it before
 * the app loads. This keeps that copy in step with the server's, so a phone shows the desktop's.
 */
export function VibeBossMascotSync() {
  const settings = useAtomValue(primaryServerConfigAtom)?.settings;
  const hasPrimary = usePrimaryEnvironment() !== null;
  const ready = settings !== undefined && hasPrimary;
  const [image] = useSplashImage();
  const [side, setSide] = useMascotSide();
  const [lift, setLift] = useMascotLift();

  // The server keeps the built-in figure as "" so null can mean "never shared".
  useSyncedMascotField({
    key: "vibebossMascotImage",
    ready,
    local: image ?? "",
    server: serverField(settings, "vibebossMascotImage"),
    isDefault: image === null,
    take: (value: string) => saveSharedSplashImage(value === "" ? null : value),
    isStored: (value: string) => isSplashImageStored(value === "" ? null : value),
    prepare: (value: string) => (value === "" ? Promise.resolve(value) : shrinkMascotImage(value)),
  });
  useSyncedMascotField<MascotSide>({
    key: "vibebossMascotSide",
    ready,
    local: side,
    server: serverField(settings, "vibebossMascotSide"),
    isDefault: side === "right",
    take: setSide,
  });
  useSyncedMascotField({
    key: "vibebossMascotLift",
    ready,
    local: lift,
    server: serverField(settings, "vibebossMascotLift"),
    isDefault: lift === DEFAULT_MASCOT_LIFT,
    take: setLift,
  });

  return null;
}
