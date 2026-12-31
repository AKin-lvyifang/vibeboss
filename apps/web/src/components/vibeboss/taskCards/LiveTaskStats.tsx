import { useAtomValue } from "@effect/atom-react";
import { quotaRings } from "@t3tools/client-runtime/vibeboss-quota-rings";
import { mergeTaskCardStats } from "@t3tools/client-runtime/vibeboss-task-card-stats";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { TaskCardStats } from "@t3tools/contracts/vibebossTaskCards";
import { useNavigate } from "@tanstack/react-router";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useMessages } from "gt-react";
import { CpuIcon, FileTextIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
import { providerClients } from "~/components/settings/providerDriverMeta";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useClientSettings } from "~/hooks/useSettings";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useEnvironmentProviders, useEnvironments } from "~/state/environments";
import { environmentPresentations } from "~/state/presentation";
import { vibeBossEnvironment } from "~/state/vibeboss";
import { formatUpcomingTimestamp } from "~/timestampFormat";

import { localDay } from "./taskDates";
import type { TaskStatsData } from "./TaskStatsPage";

type Query = readonly [ids: ReadonlyArray<EnvironmentId>, days: 7 | 30, utcOffsetMinutes: number];
const statsOf = (environmentId: EnvironmentId, days: 7 | 30, utcOffsetMinutes: number) =>
  vibeBossEnvironment.taskCards.stats({ environmentId, input: { days, utcOffsetMinutes } });

/** The numbers of every computer in a Query, in its order. */
const statsAtom = Atom.family((key: string) =>
  Atom.make((get) => {
    const [ids, days, utcOffsetMinutes] = JSON.parse(key) as Query;
    return ids.map((id) => {
      const result = get(statsOf(id, days, utcOffsetMinutes));
      return {
        value: Option.getOrNull(AsyncResult.value(result)) as TaskCardStats | null,
        failed: AsyncResult.isFailure(result),
      };
    });
  }).pipe(Atom.withLabel("web-task-card-stats")),
);

const SHORT_NAMES: Readonly<Record<string, string>> = { claudeAgent: "Claude" };

/** The statistics of every computer this client is connected to, read while they are on screen. */
export function LiveTaskStats(props: {
  readonly days: 7 | 30;
  readonly children: (data: TaskStatsData) => ReactNode;
}) {
  const m = useMessages();
  const navigate = useNavigate();
  const { environments, isReady } = useEnvironments();
  const providers = useEnvironmentProviders();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const known = environments.filter(({ entry }) => entry.enabled);
  const ids = known.map(({ environmentId }) => environmentId);
  const utcOffsetMinutes = -new Date(now).getTimezoneOffset();
  const results = useAtomValue(
    statsAtom(JSON.stringify([ids, props.days, utcOffsetMinutes] satisfies Query)),
  );
  const computers = known.map(({ label, connection: { phase } }, index) => ({
    label,
    online: phase === "connected",
    waiting:
      (phase === "connected" || phase === "connecting") &&
      results[index]!.value === null &&
      !results[index]!.failed,
    value: results[index]!.value,
  }));
  const loading = !isReady || computers.some(({ waiting }) => waiting);
  // The old numbers stay until every computer answered for the other number of days.
  const [settled, setSettled] = useState<typeof results | null>(null);
  if (!loading && settled !== results) setSettled(results);
  const shown = loading && settled !== null ? settled : results;
  const stats = mergeTaskCardStats(
    shown.flatMap(({ value }) => (value === null ? [] : [value])),
    utcOffsetMinutes,
  );
  const allowed = new Map(
    [...presentations].map(([id, presentation]) => {
      const config = presentation.serverConfig;
      if (config === null) return [id, presentation] as const;
      const readable = config.providers.filter(
        ({ instanceId }) => config.settings.providerInstances[instanceId]?.usageAccess !== "denied",
      );
      return [id, { ...presentation, serverConfig: { ...config, providers: readable } }] as const;
    }),
  );
  const models = [...providers.values()].flat().flatMap((provider) => provider.models);
  return props.children({
    stats,
    status: stats !== null ? "ready" : loading ? "loading" : "failed",
    retry: () => {
      for (const id of ids) appAtomRegistry.refresh(statsOf(id, props.days, utcOffsetMinutes));
    },
    behind: computers.flatMap(({ label, online, waiting, value }) =>
      waiting || (online && value !== null)
        ? []
        : [{ label, online, until: value === null ? null : localDay(value.computedAt) }],
    ),
    quotas: quotaRings(allowed, now),
    agentName: (driver) =>
      SHORT_NAMES[driver] ?? providerClients.get(driver)?.label ?? String(driver),
    agentLogo: (driver) => (
      <ProviderInstanceIcon driverKind={driver} displayName="" showBadge={false} />
    ),
    shareIcon: ({ driver }, by) => {
      if (driver !== undefined) {
        return (
          <ProviderInstanceIcon
            driverKind={ProviderDriverKind.make(driver)}
            displayName=""
            size="compact"
            showBadge={false}
          />
        );
      }
      return by === "models" ? <CpuIcon aria-hidden /> : <FileTextIcon aria-hidden />;
    },
    modelName: (slug) => {
      const model = models.find((one) => one.slug === slug);
      return model?.shortName ?? model?.name ?? slug;
    },
    formatWhen: (iso) => formatUpcomingTimestamp(iso, timestampFormat, undefined, undefined, m),
    openUsage: () => void navigate({ to: "/usage" }),
  });
}
