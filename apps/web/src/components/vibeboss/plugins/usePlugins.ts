import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { MarketText } from "@t3tools/contracts/vibebossMarket";
import { useLocale } from "gt-react";
import { environmentPresentations } from "~/state/presentation";
import { useEnvironmentQuery } from "~/state/query";
import { vibeBossEnvironment } from "~/state/vibeboss";

export function usePluginText() {
  const locale = useLocale();
  return (text: MarketText) => (locale.startsWith("zh") ? text.zh : text.en);
}

export function usePluginSnapshot(environmentId: EnvironmentId | null) {
  return useEnvironmentQuery(
    environmentId ? vibeBossEnvironment.plugins.subscribe({ environmentId, input: {} }) : null,
  );
}

export function usePlugins(environmentId: EnvironmentId | null) {
  const capabilities = useAtomValue(environmentPresentations.serverConfigsAtom, (configs) =>
    environmentId ? configs.get(environmentId)?.environment.capabilities : undefined,
  );
  const allowed = useAtomValue(vibeBossEnvironment.plugins.open.permissionAtom(environmentId));
  const supported = capabilities?.vibebossPlugins === 1 && allowed;
  const query = usePluginSnapshot(supported ? environmentId : null);
  return {
    capabilities,
    supported,
    error: query.error,
    ready: query.isSuccess,
    installed: query.data?.installed,
    services: query.data?.installedServices ?? [],
    running: query.data?.running ?? [],
    enabled: query.data?.installed.filter((entry) => entry.enabled && !entry.blockedReason) ?? [],
  };
}
