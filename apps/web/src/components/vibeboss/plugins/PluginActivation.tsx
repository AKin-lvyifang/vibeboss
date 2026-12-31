import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PluginInstalled, PluginListing } from "@t3tools/contracts/vibebossPlugins";
import { useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";
import { useAtomCommand } from "~/state/use-atom-command";
import { vibeBossEnvironment } from "~/state/vibeboss";
import { toastManager } from "../../ui/toast";
import { usePluginText } from "./usePlugins";

function reasonText(gt: ReturnType<typeof useGT>, reason: unknown) {
  switch (reason) {
    case "offline":
      return gt`The community is offline. Check your connection and try again.`;
    case "not_found":
      return gt`The plugin is no longer installed. Reinstall it from the community.`;
    case "changed":
      return gt`The plugin changed. Review the new version and try again.`;
    case "denied":
      return gt`Permission denied. Enable the plugin in the desktop app with full access.`;
    case "blocked":
    case "disable":
      return gt`An administrator disabled this plugin. Try again after the restriction is lifted.`;
    case "write_failed":
      return gt`Settings could not be saved. Check disk space and write permissions.`;
    case "timeout":
      return gt`Startup timed out. Try again later.`;
    case "resource_limit":
      return gt`The plugin exceeded its resource limit. Contact the author.`;
    case "load_failed":
    case "bad_package":
    case "plugin_error":
      return gt`The plugin failed to load. Update or reinstall it.`;
    default:
      return gt`The service did not confirm the change. Refresh and try again.`;
  }
}

export function usePluginActivation(environmentId: EnvironmentId) {
  const gt = useGT();
  const text = usePluginText();
  const toggle = useAtomCommand(vibeBossEnvironment.plugins.setEnabled, { reportFailure: false });
  const [failure, setFailure] = useState<{
    plugin: PluginListing;
    enabled: boolean;
    origin: string;
    reason: unknown;
  }>();
  const change = async (plugin: PluginListing, enabled: boolean, origin = "detail") => {
    const { id, digest } = plugin;
    setFailure(undefined);
    const result = await toggle({ environmentId, input: { id, digest, enabled } });
    if (result._tag === "Success") return;
    const error = squashAtomCommandFailure(result);
    const reason =
      error && typeof error === "object" && "reason" in error ? error.reason : undefined;
    setFailure({ plugin, enabled, reason, origin });
    return reason;
  };
  const feedback = (entry: PluginInstalled | undefined, origin = "detail") => {
    if (
      !failure ||
      !entry ||
      entry.plugin.id !== failure.plugin.id ||
      entry.plugin.digest !== failure.plugin.digest ||
      entry.enabled === failure.enabled ||
      origin !== failure.origin
    )
      return null;
    const name = text(entry.plugin.name);
    return (
      <div
        role="alert"
        className="col-span-full w-full shrink-0 wrap-anywhere text-destructive-foreground text-xs"
      >
        {failure.enabled
          ? gt`Could not enable “${{ name }}”.`
          : gt`Could not disable “${{ name }}”.`}{" "}
        {reasonText(gt, failure.reason)}
      </div>
    );
  };
  return { change, feedback, clear: () => setFailure(undefined) };
}

// A native plugin can fail to load when first used, after the switch request has succeeded.
export function PluginStartupFeedback({ items }: { items: readonly PluginInstalled[] }) {
  const gt = useGT();
  const text = usePluginText();
  const previous = useRef(items);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publish subsequent load failures from the installed-plugin subscription to the toast manager.
  useEffect(() => {
    for (const item of items) {
      if (
        !item.loadFailed ||
        previous.current.some((prior) => prior.plugin.id === item.plugin.id && prior.loadFailed)
      )
        continue;
      const name = text(item.plugin.name);
      toastManager.add({
        type: "error",
        title: gt`Could not start “${{ name }}”.`,
        description:
          item.enabled && item.rolledBackFrom
            ? gt`The previous version was restored. Check for updates.`
            : reasonText(gt, "load_failed"),
      });
    }
    previous.current = items;
  }, [gt, items, text]);
  return null;
}
