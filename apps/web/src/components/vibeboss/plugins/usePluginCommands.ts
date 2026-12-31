import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PluginListing } from "@t3tools/contracts/vibebossPlugins";
import { foldSearchText } from "@t3tools/shared/path";
import type { ComposerTrigger } from "~/composer-logic";
import { usePlugins, usePluginText } from "./usePlugins";

export interface PluginCommand {
  type: "plugin";
  id: string;
  label: string;
  description: string;
  prompt: string;
  plugin: PluginListing;
}

export function usePluginCommands(environmentId: EnvironmentId, trigger: ComposerTrigger | null) {
  const slash = trigger?.kind === "slash-command";
  const { enabled } = usePlugins(slash ? environmentId : null);
  const text = usePluginText();
  if (!slash) return [];
  const query = foldSearchText(trigger.query.trim());
  const items: PluginCommand[] = [];
  for (const { plugin } of enabled) {
    const name = text(plugin.name);
    const description = text(plugin.summary);
    if (
      query &&
      ![plugin.id, plugin.name.zh, plugin.name.en, description].some((value) =>
        foldSearchText(value).includes(query),
      )
    )
      continue;
    items.push({
      type: "plugin",
      id: "plugin:" + plugin.id,
      label: name,
      description,
      plugin,
      prompt: `${name} (${plugin.id}) · ${text(plugin.example)}`,
    });
  }
  return items;
}
