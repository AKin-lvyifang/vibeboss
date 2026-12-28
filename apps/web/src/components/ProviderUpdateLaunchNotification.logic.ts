import { formatConjunctionList } from "@t3tools/client-runtime/list-format";
import {
  isProviderUpdateActive,
  getProviderRestartNotice as sharedRestartNotice,
} from "@t3tools/client-runtime/provider-update";
import {
  dedupeProvidersByUpdateGroup,
  getProviderUpdatedDescription,
  providerUpdateGroupKey,
  providerUpdateName,
  providerUpdateTargets,
  type ProviderUpdateCandidate,
} from "@t3tools/client-runtime/provider-update-all";
import type { ServerProvider } from "@t3tools/contracts/server";
import { getLocale, mSource, msg, part, plural } from "gt-react";
import type { MessageResolver } from "../i18n/messages";
import { reuseProvidersIgnoringCheckedAt } from "../state/serverProviders.logic";
import { providerUpdateMessage } from "./vibeboss/providerUpdateMessages";

export type ProviderUpdateSidebarPillTone = "loading" | "warning" | "error" | "success";

export interface ProviderUpdateSidebarPillView {
  readonly key: string;
  readonly tone: ProviderUpdateSidebarPillTone;
  readonly title: string;
  readonly description: string;
  readonly dismissible?: boolean;
  readonly dismissAfterVisibleMs?: number;
  readonly dismissKeys?: ReadonlyArray<string>;
}

interface ProviderUpdateSidebarPillOptions {
  readonly visibleAfterIso?: string;
  readonly dismissedKeys?: ReadonlySet<string>;
}

const PROVIDER_UPDATE_SUCCESS_VISIBLE_MS = 3_000;

function formatVersion(value: string): string {
  return value.startsWith("v") ? value : `v${value}`;
}

function getProviderUpdatedTitle(
  provider: Pick<
    ServerProvider,
    "driver" | "displayName" | "versionAdvisory" | "version" | "installedVersion"
  >,
  resolve: MessageResolver,
): string {
  const providerName = providerUpdateName(provider);
  const version = provider.installedVersion ?? provider.version;
  return version
    ? resolve(msg`${{ provider: providerName }} updated: ${{ version: formatVersion(version) }}`)
    : resolve(msg`${{ provider: providerName }} updated`);
}

function getProviderRestartNotice(
  provider: Parameters<typeof sharedRestartNotice>[0],
  resolve: MessageResolver,
): string | null {
  const notice = sharedRestartNotice(provider);
  return notice ? providerUpdateMessage(notice, resolve) : null;
}
function getProviderFailedUpdateTitle(
  provider: Pick<ServerProvider, "driver" | "displayName" | "versionAdvisory">,
  resolve: MessageResolver,
): string {
  const providerName = providerUpdateName(provider);
  const attemptedVersion = provider.versionAdvisory?.latestVersion;
  return attemptedVersion
    ? resolve(
        msg`${{ provider: providerName }} ${{ version: formatVersion(attemptedVersion) }} update failed`,
      )
    : resolve(msg`${{ provider: providerName }} update failed`);
}

/** Picks targets from fresh check times, then keeps `previous` while only check times change. */
export function reuseProviderUpdateCandidates(
  previous: ReadonlyArray<ProviderUpdateCandidate> | null,
  providers: ReadonlyArray<ServerProvider>,
): ReadonlyArray<ProviderUpdateCandidate> {
  return reuseProvidersIgnoringCheckedAt(previous, providerUpdateTargets(providers));
}

function formatProviderList(
  providers: ReadonlyArray<Pick<ServerProvider, "driver" | "displayName" | "versionAdvisory">>,
  resolve: MessageResolver,
) {
  return formatConjunctionList(providers.map(providerUpdateName), getLocale(), resolve);
}

function getUpdateFinishedAt(provider: ServerProvider): string | null {
  return provider.updateState?.finishedAt ?? null;
}

function isRecentTerminalProvider(
  provider: ServerProvider,
  visibleAfterIso: string | undefined,
): boolean {
  const status = provider.updateState?.status;
  if (status !== "failed" && status !== "unchanged" && status !== "succeeded") {
    return false;
  }
  if (visibleAfterIso === undefined) {
    return true;
  }
  const finishedAt = getUpdateFinishedAt(provider);
  return finishedAt !== null && finishedAt >= visibleAfterIso;
}

function latestFinishedAtForProviders(providers: ReadonlyArray<ServerProvider>): string | null {
  return providers.reduce<string | null>((latest, provider) => {
    const finishedAt = getUpdateFinishedAt(provider);
    if (finishedAt === null) {
      return latest;
    }
    return latest === null || finishedAt > latest ? finishedAt : latest;
  }, null);
}

function terminalUpdateKey(provider: ServerProvider): string {
  return `${provider.updateState?.status}:${providerUpdateGroupKey(provider)}:${provider.updateState?.finishedAt ?? "pending"}:${provider.updateState?.message ?? ""}`;
}

function terminalPillIdentity(providers: ReadonlyArray<ServerProvider>) {
  const dismissKeys = providers.map(terminalUpdateKey).toSorted();
  return { key: dismissKeys.join("|"), dismissKeys };
}

/** Use each group's latest finished instance so an older default-instance result cannot hide it. */
function latestTerminalProvidersByUpdateGroup(providers: ReadonlyArray<ServerProvider>) {
  const latestProviders = new Map<string, ServerProvider>();

  for (const provider of providers) {
    const key = providerUpdateGroupKey(provider);
    const current = latestProviders.get(key);
    const finishedAt = getUpdateFinishedAt(provider) ?? "";
    const currentFinishedAt = current ? (getUpdateFinishedAt(current) ?? "") : "";
    // The server mirrors one result to every instance of an installation, so a tie keeps the first.
    if (
      !current ||
      finishedAt > currentFinishedAt ||
      (finishedAt === currentFinishedAt && !provider.versionAdvisory?.installationId)
    ) {
      latestProviders.set(key, provider);
    }
  }

  return [...latestProviders.values()];
}

export function getProviderUpdateSidebarPillView(
  providers: ReadonlyArray<ServerProvider>,
  options?: ProviderUpdateSidebarPillOptions,
  resolve: MessageResolver = mSource,
): ProviderUpdateSidebarPillView | null {
  // Filter active instances before grouping them because update state is per instance.
  const activeProviders = dedupeProvidersByUpdateGroup(providers.filter(isProviderUpdateActive));
  if (activeProviders.length > 0) {
    const activeProvider = activeProviders[0]!;
    const activeProviderName = providerUpdateName(activeProvider);
    return {
      key: `loading:${activeProviders
        .map(
          (provider) =>
            `${providerUpdateGroupKey(provider)}:${provider.updateState?.status ?? "idle"}`,
        )
        .toSorted()
        .join("|")}`,
      tone: "loading",
      title:
        activeProviders.length === 1
          ? resolve(msg`Updating ${{ provider: activeProviderName }}`)
          : resolve(
              msg`${plural(
                { count: activeProviders.length },
                {
                  one: part`Updating ${{ count: activeProviders.length }} providers`,
                  other: part`Updating ${{ count: activeProviders.length }} providers`,
                },
              )}`,
            ),
      description:
        activeProviders.length === 1
          ? resolve(
              msg`${{ providers: formatProviderList(activeProviders, resolve) }} update in progress.`,
            )
          : resolve(
              msg`${{ providers: formatProviderList(activeProviders, resolve) }} updates are in progress.`,
            ),
    };
  }

  const recentTerminalProviders = latestTerminalProvidersByUpdateGroup(
    providers.filter((provider) => isRecentTerminalProvider(provider, options?.visibleAfterIso)),
  ).filter((provider) => !options?.dismissedKeys?.has(terminalUpdateKey(provider)));
  const terminalCandidates: ProviderUpdateSidebarPillView[] = [];

  const failedProviders = recentTerminalProviders.filter(
    (provider) => provider.updateState?.status === "failed",
  );
  if (failedProviders.length > 0) {
    const failedProvider = failedProviders[0]!;
    terminalCandidates.push({
      ...terminalPillIdentity(failedProviders),
      tone: "error",
      title:
        failedProviders.length === 1
          ? getProviderFailedUpdateTitle(failedProvider, resolve)
          : resolve(
              msg`${plural(
                { count: failedProviders.length },
                {
                  one: part`${{ count: failedProviders.length }} provider updates failed`,
                  other: part`${{ count: failedProviders.length }} provider updates failed`,
                },
              )}`,
            ),
      description: getFailedProviderUpdateDescription(failedProviders, resolve),
      dismissible: true,
    });
  }

  const unchangedProviders = recentTerminalProviders.filter(
    (provider) => provider.updateState?.status === "unchanged",
  );
  if (unchangedProviders.length > 0) {
    const unchangedProvider = unchangedProviders[0]!;
    const unchangedProviderName = providerUpdateName(unchangedProvider);
    terminalCandidates.push({
      ...terminalPillIdentity(unchangedProviders),
      tone: "warning",
      title:
        unchangedProviders.length === 1
          ? resolve(msg`${{ provider: unchangedProviderName }} still needs an update`)
          : resolve(
              msg`${plural(
                { count: unchangedProviders.length },
                {
                  one: part`${{ count: unchangedProviders.length }} providers still need updates`,
                  other: part`${{ count: unchangedProviders.length }} providers still need updates`,
                },
              )}`,
            ),
      description:
        unchangedProviders.length === 1
          ? resolve(
              msg`${{ providers: formatProviderList(unchangedProviders, resolve) }} still appears outdated. Review provider settings for details.`,
            )
          : resolve(
              msg`${{ providers: formatProviderList(unchangedProviders, resolve) }} still appear outdated. Review provider settings for details.`,
            ),
      dismissible: true,
    });
  }

  const succeededProviders = recentTerminalProviders.filter(
    (provider) => provider.updateState?.status === "succeeded",
  );
  if (succeededProviders.length > 0) {
    const succeededProvider = succeededProviders[0]!;
    terminalCandidates.push({
      ...terminalPillIdentity(succeededProviders),
      tone: "success",
      title:
        succeededProviders.length === 1
          ? getProviderUpdatedTitle(succeededProvider, resolve)
          : resolve(
              msg`${plural(
                { count: succeededProviders.length },
                {
                  one: part`${{ count: succeededProviders.length }} providers updated`,
                  other: part`${{ count: succeededProviders.length }} providers updated`,
                },
              )}`,
            ),
      description:
        [
          ...new Set(
            succeededProviders
              .map((provider) => getProviderRestartNotice(provider, resolve))
              .filter(Boolean),
          ),
        ].join("\n") || getProviderUpdatedDescription(succeededProviders.length, resolve),
      dismissAfterVisibleMs: PROVIDER_UPDATE_SUCCESS_VISIBLE_MS,
    });
  }

  return (
    terminalCandidates
      .toSorted((left, right) => {
        const leftProviders =
          left.tone === "error"
            ? failedProviders
            : left.tone === "warning"
              ? unchangedProviders
              : succeededProviders;
        const rightProviders =
          right.tone === "error"
            ? failedProviders
            : right.tone === "warning"
              ? unchangedProviders
              : succeededProviders;
        const leftFinishedAt = latestFinishedAtForProviders(leftProviders) ?? "";
        const rightFinishedAt = latestFinishedAtForProviders(rightProviders) ?? "";
        return rightFinishedAt.localeCompare(leftFinishedAt);
      })
      .at(0) ?? null
  );
}

function getFailedProviderUpdateDescription(
  providers: ReadonlyArray<ServerProvider>,
  resolve: MessageResolver,
): string {
  if (providers.length === 1) {
    const provider = providers[0]!;
    if (provider.updateState?.message) {
      return providerUpdateMessage(provider.updateState.message, resolve);
    }
  }
  return resolve(
    msg`${{ providers: formatProviderList(providers, resolve) }} failed to update. Check provider settings for details.`,
  );
}

export {
  canOneClickUpdateProviderCandidate,
  countUpdatedProviders,
  getProviderUpdateRunOutcome,
  getProviderUpdateRunToastView,
  isProviderUpdateCandidate,
  providerUpdateCountKey,
  providerUpdateName,
} from "@t3tools/client-runtime/provider-update-all";
