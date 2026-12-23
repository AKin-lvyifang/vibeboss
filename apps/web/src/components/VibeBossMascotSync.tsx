import { useAtomValue } from "@effect/atom-react";
import type { ServerSettings } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useEffect, useEffectEvent } from "react";

import { useUpdatePrimarySettings } from "../hooks/useSettings";
import { readLocalStorageValue, writeLocalStorageValue } from "../hooks/useLocalStorage";
import { usePrimaryEnvironment } from "../state/environments";
import { primaryServerConfigAtom } from "../state/server";
import {
  DEFAULT_MASCOT_LIFT,
  type MascotSide,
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
 * both last agreed on tells a change made here (push it) from one made elsewhere (take it).
 */
function useSyncedMascotField<T extends string | number>(input: {
  readonly key: MascotSettingKey;
  readonly ready: boolean;
  readonly local: T;
  readonly server: T | null;
  readonly isDefault: boolean;
  readonly take: (value: T) => void;
  readonly prepare?: (value: T) => Promise<T>;
}) {
  const { key, ready, local, server, isDefault } = input;
  const syncedKey = `vibeboss:mascot-synced:${key}`;
  const updateSettings = useUpdatePrimarySettings();
  const markSynced = (value: T) =>
    writeLocalStorageValue(syncedKey, fingerprint(value), null, SyncedFingerprint);

  const take = useEffectEvent((value: T) => {
    input.take(value);
    markSynced(value);
  });
  const push = useEffectEvent((value: T, isCancelled: () => boolean) => {
    void (input.prepare ? input.prepare(value) : Promise.resolve(value)).then((prepared) => {
      if (isCancelled()) return;
      if (prepared !== value) input.take(prepared);
      // The fingerprint moves only when the server echoes a value back: a save confirmed after
      // another device's newer one must not mark this device's stale value as agreed. A failed save
      // is not retried until the value changes again, so it reports once.
      updateSettings({ [key]: prepared });
    });
  });
  const agree = useEffectEvent((value: T) => markSynced(value));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Mirrors the server's mascot into localStorage, which the splash screen and HUD read outside React, and pushes local edits back.
  useEffect(() => {
    if (!ready) return;
    if (server !== null && fingerprint(server) === fingerprint(local)) {
      agree(server);
      return;
    }
    const synced = readLocalStorageValue(syncedKey, null, SyncedFingerprint);
    if (server !== null && fingerprint(server) !== synced) {
      take(server);
      return;
    }
    // A device that never changed this field has nothing to share.
    if (server === null && isDefault) return;
    let cancelled = false;
    const timer = window.setTimeout(() => push(local, () => cancelled), PUSH_DELAY_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [ready, local, server, isDefault, syncedKey]);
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
  const [image, setImage] = useSplashImage();
  const [side, setSide] = useMascotSide();
  const [lift, setLift] = useMascotLift();

  // The server keeps the built-in figure as "" so null can mean "never shared".
  useSyncedMascotField({
    key: "vibebossMascotImage",
    ready,
    local: image ?? "",
    server: serverField(settings, "vibebossMascotImage"),
    isDefault: image === null,
    take: (value: string) => setImage(value === "" ? null : value),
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
