import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PluginListing, PluginSnapshot } from "@t3tools/contracts/vibebossPlugins";
import type { ServiceListing } from "@t3tools/contracts/vibebossServicePlugins";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";
import { environmentCatalog } from "../../../connection/catalog";
import { useStableCallback } from "../../../hooks/useStableCallback";
import { usePluginActivation } from "../plugins/PluginActivation";
import { usePluginSnapshot, usePluginText } from "../plugins/usePlugins";
import { useEnvironmentConnection } from "../../../state/presentation";
import { useAtomCommand } from "../../../state/use-atom-command";
import { vibeBossEnvironment } from "../../../state/vibeboss";
import { toastManager } from "../../ui/toast";
import type { Community } from "./useCommunity";
import { installRestriction } from "./installRestriction";
import { unwrap } from "./useCommunityApi";
import { useServicePlugins } from "./useServicePlugins";

type Preview = {
  current: PluginListing;
  target: PluginListing;
  changedFiles: readonly string[];
  consentRef: string;
};
type Catalog = PluginSnapshot & {
  plugins: readonly PluginListing[];
  services?: readonly ServiceListing[];
  offline: boolean;
};
const commands = vibeBossEnvironment.plugins;
export function useCommunityPlugins(environmentId: EnvironmentId, community: Community) {
  const { api, text } = community;
  const gt = useGT();
  const navigate = useNavigate();
  const selected = useSearch({ from: "/_chat/community", select: (s) => s.plugin });
  const [notice, setNotice] = useState<{ id: string; value: string }>();
  const canRead = useAtomValue(commands.list.permissionAtom(environmentId));
  const canWrite = useAtomValue(commands.install.permissionAtom(environmentId));
  const canOpen = useAtomValue(commands.open.permissionAtom(environmentId));
  const supported = api.plugins && canRead;
  // Cached capabilities can select the plugin tab before the RPC session is ready.
  const { connection } = useEnvironmentConnection(environmentId);
  const connected = connection?.phase === "connected";
  const unavailable = connection?.phase === "offline" || connection?.error != null;
  const reconnect = useAtomCommand(environmentCatalog.retryNow, { reportFailure: false });
  const live = usePluginSnapshot(supported ? environmentId : null);
  const blocked =
    live.data?.installed
      .filter((item) => item.blockedReason)
      .map((item) => item.plugin.id)
      .join("|") ?? "";
  const list = useAtomCommand(commands.list, { reportFailure: false });
  const install = useAtomCommand(commands.install, { reportFailure: false });
  const prepare = useAtomCommand(commands.prepare, { reportFailure: false });
  const activation = usePluginActivation(environmentId);
  const remove = useRemovePlugin(environmentId);
  const [catalog, setCatalog] = useState<Catalog>();
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  const [busy, setBusy] = useState<string>();
  const [preview, setPreview] = useState<Preview>();
  const [removing, setRemoving] = useState<PluginListing>();
  const load = useStableCallback(async (signal: AbortSignal, attempt: number) => {
    setFailed(false);
    if (!attempt) {
      const cached = await list({ environmentId, input: {} }, { signal });
      if (signal.aborted) return;
      if (cached._tag === "Success") setCatalog(cached.value);
    }
    const result = await list({ environmentId, input: { refresh: true } }, { signal });
    if (signal.aborted) return;
    if (result._tag === "Failure") setFailed(true);
    else setCatalog(result.value);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- query the selected server when its plugin service is available
  useEffect(() => {
    if (!supported || !connected) return;
    const controller = new AbortController();
    void load(controller.signal, attempt);
    return () => controller.abort();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the server filters blocked versions out of the catalog, so removing a block also needs a new list.
  }, [load, supported, connected, attempt, blocked]);

  const show = (plugin?: string) => {
    activation.clear();
    setNotice(undefined);
    void navigate({
      to: "/community",
      search: { tab: "plugins", environmentId, ...(plugin ? { plugin } : {}) },
      replace: true,
    });
  };
  const open = (plugin: PluginListing) => {
    const { id, places } = plugin;
    if (places.includes("side")) {
      void navigate({
        to: "/vibeboss-plugin/$pluginId",
        params: { pluginId: id },
        search: { environmentId },
      });
    } else if (places.includes("chat") || places.includes("tool")) {
      const example = text(plugin.example);
      void api.openDraft(gt`Use plugin ${{ id }} to do this: ${{ example }}`);
    } else if (places.includes("panel")) {
      void api.openDraft("", id);
    }
  };
  const snapshot = live.data ?? catalog;
  const services = useServicePlugins(environmentId, snapshot?.installedServices ?? [], {
    show,
    open: (prompt) => void api.openDraft(prompt),
    reload: () => retry((n) => n + 1),
  });
  const run = async (
    plugin: PluginListing,
    action: "prepare" | "install" | "update" | "enable" | "disable" | "remove",
    origin?: string,
  ) => {
    if (busy || !canWrite) return;
    const { id, digest } = plugin;
    const name = text(plugin.name);
    const request = { environmentId, input: { id, digest } };
    setBusy(id);
    activation.clear();
    setNotice(undefined);
    const applyChange = async () => {
      switch (action) {
        case "prepare":
          setPreview(unwrap(await prepare(request)));
          return;
        case "update":
          if (preview?.target.digest !== digest) return;
          unwrap(
            await install({ environmentId, input: { id, digest, consentRef: preview.consentRef } }),
          );
          setPreview(undefined);
          break;
        case "install":
          unwrap(await install(request));
          break;
        case "disable":
        case "enable":
          if ((await activation.change(plugin, action === "enable", origin)) === "changed")
            retry((n) => n + 1);
          return;
        case "remove":
          await remove(plugin);
          setRemoving(undefined);
          show();
          return;
      }
      const title =
        action === "install" ? gt`Installed “${{ name }}”.` : gt`Updated “${{ name }}”.`;
      if (selected === id) setNotice({ id, value: title });
      else toastManager.add({ type: "success", title });
    };
    return applyChange()
      .catch((error: unknown) => {
        const reason =
          error && typeof error === "object" && "reason" in error ? error.reason : undefined;
        if (reason === "changed") {
          setPreview(undefined);
          retry((n) => n + 1);
        }
        toastManager.add({
          type: "error",
          title:
            installRestriction(error, "plugin", gt) ??
            (reason === "offline"
              ? gt`Unable to connect to the community right now.`
              : reason === "changed"
                ? gt`The plugin changed. Review the new version and try again.`
                : reason === "denied"
                  ? gt`This connection does not have permission to perform this action.`
                  : reason === "too_large"
                    ? gt`Plugins cannot exceed 50 MB before or after extraction, 5 MB for tool code or 64 KB per manifest or guide.`
                    : reason === "bad_package"
                      ? gt`Plugin verification failed.`
                      : gt`Something went wrong. Please try again.`),
        });
      })
      .finally(() => {
        setBusy(undefined);
      });
  };
  return {
    text,
    supported,
    feedback: activation.feedback,
    notice: notice?.id === selected ? notice?.value : undefined,
    canWrite,
    canOpen,
    open,
    show,
    run,
    busy,
    preview,
    removing,
    setRemoving,
    cancel: () => {
      setPreview(undefined);
      setRemoving(undefined);
    },
    services,
    serviceItems: catalog?.services ?? [],
    items: catalog?.plugins.filter((p) => p.label !== "trial") ?? [],
    installed: (id: string) => snapshot?.installed.find((i) => i.plugin.id === id),
    offline: !!catalog?.offline || failed || unavailable,
    loading: !catalog && !failed && !unavailable,
    retry: () => (connected ? retry((n) => n + 1) : void reconnect(environmentId)),
  };
}
export type CommunityPlugins = ReturnType<typeof useCommunityPlugins>;

export function useRemovePlugin(environmentId: EnvironmentId) {
  const gt = useGT();
  const text = usePluginText();
  const remove = useAtomCommand(commands.remove, { reportFailure: false });
  const undo = useAtomCommand(commands.undoRemove);
  return async (plugin: PluginListing) => {
    const { id, digest } = plugin;
    const name = text(plugin.name);
    const { at } = unwrap(await remove({ environmentId, input: { id, digest } }));
    const toastId = toastManager.add({
      type: "success",
      title: gt`Removed “${{ name }}”.`,
      actionProps: {
        children: gt`Undo`,
        onClick: async () => {
          toastManager.close(toastId);
          const result = await undo({ environmentId, input: { id, at } });
          if (result._tag === "Success")
            toastManager.add({ type: "success", title: gt`Restored “${{ name }}”.` });
        },
      },
    });
  };
}
