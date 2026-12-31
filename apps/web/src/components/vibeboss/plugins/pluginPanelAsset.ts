import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PluginView } from "@t3tools/contracts/vibebossPlugins";
import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import { injectMcpAppCsp } from "@t3tools/shared/mcpApp";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentPresentations } from "~/state/presentation";
import { readPreparedConnection } from "~/state/session";

type Panel = NonNullable<PluginView["panelAsset"]>;
const pending = new Map<string, Promise<string>>();
// Share concurrent opens. Keep at most one completed page for a minute, never across disconnects.
let evict: (() => void) | undefined;

async function read(environmentId: EnvironmentId, panel: Panel, signal: AbortSignal) {
  const base = readPreparedConnection(environmentId)?.httpBaseUrl;
  const url = base && resolveAssetUrl(base, panel.relativeUrl);
  if (!url || !panel.relativeUrl.startsWith("/api/assets/")) throw new Error("No panel URL");
  const response = await fetch(url, {
    signal,
    redirect: "error",
    cache: "no-store",
    credentials: "omit",
  });
  if (!response.ok) throw new Error("Panel unavailable");
  const bytes = new Uint8Array(await response.arrayBuffer());
  const hash = crypto.subtle
    ? new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))
    : (await import("@noble/hashes/sha2.js")).sha256(bytes);
  if (Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join("") !== panel.digest)
    throw new Error("Invalid panel");
  return injectMcpAppCsp(new TextDecoder().decode(bytes), undefined);
}

export function loadPluginPanel(environmentId: EnvironmentId, panel: Panel) {
  const key = environmentId + ":" + panel.digest;
  const prior = pending.get(key);
  if (prior) return prior;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const unsubscribe = appAtomRegistry.subscribe(
    environmentPresentations.connectionPhaseAtom(environmentId),
    (phase) => {
      if (phase !== "connected") clear();
    },
  );
  function clear() {
    clearTimeout(timer);
    unsubscribe();
    controller.abort();
    if (pending.get(key) === request) pending.delete(key);
    if (evict === clear) evict = undefined;
  }
  const request = read(environmentId, panel, controller.signal).then(
    (html) => {
      controller.signal.throwIfAborted();
      evict?.();
      evict = clear;
      timer = setTimeout(clear, 60000);
      return html;
    },
    (error: unknown) => {
      clear();
      throw error;
    },
  );
  pending.set(key, request);
  return request;
}
