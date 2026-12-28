import { useAtomValue } from "@effect/atom-react";
import {
  CHATGPT_USAGE_URL,
  collectHttpQuotaSources,
  collectLimitAccounts,
  collectLimitPools,
  remainingPercent,
  usageLimitDisplayPercent,
} from "@t3tools/shared/usageLimits";
import {
  collectExternalUsageLinks,
  collectLimitNotices,
  formatResetsIn,
} from "@t3tools/shared/usageLimitsCopy";
import { T, useGT, useMessages } from "gt-react";
import { AlertTriangleIcon, ExternalLinkIcon } from "lucide-react";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings } from "../../hooks/useSettings";
import { ensureLocalApi } from "../../localApi";
import { environmentPresentations } from "../../state/presentation";
import { OpenAI } from "../Icons";
import { Alert, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import {
  type PlanQuotaRefreshSignal,
  VibeBossPlanQuotaSection,
} from "../vibeboss/VibeBossPlanQuotaSection";
import {
  type UsageLimitsHeader,
  useUsagePermissions,
  VibeBossUsageAccessQuestion,
  VibeBossUsageLimitsLayout,
} from "../vibeboss/VibeBossUsagePermissions";
import type { UsageAccessPrompt } from "./UsageAccessDialog";
import { UsageLimitLedger } from "./UsageLimitLedger";

type ExternalUsageLink = ReturnType<typeof collectExternalUsageLinks>[number];

function ExternalUsageMessage({ link }: { readonly link: ExternalUsageLink }) {
  return link.url === CHATGPT_USAGE_URL ? (
    <T>
      VibeBoss cannot show limits for ChatGPT connections. View your usage in ChatGPT, or use a
      Codex CLI subscription login to see limits here.
    </T>
  ) : (
    (link.message ?? null)
  );
}

function ManageUsageButton({ link }: { readonly link: ExternalUsageLink }) {
  const gt = useGT();
  return (
    <Button
      variant="ghost-muted"
      size="xs"
      onClick={() => void ensureLocalApi().shell.openExternal(link.url)}
    >
      {gt`Manage usage`}
      <ExternalLinkIcon className="size-3.5" aria-hidden="true" />
    </Button>
  );
}

export function UsageLimitsSection({
  now: refreshedAt,
  accessPrompts,
  renderHeader,
  refresh,
}: {
  readonly renderHeader: UsageLimitsHeader;
  readonly now: number;
  readonly accessPrompts: readonly UsageAccessPrompt[];
  readonly refresh?: PlanQuotaRefreshSignal | undefined;
}) {
  const now = Math.max(refreshedAt, Date.parse(`${useNowMinute()}:00Z`));
  const all = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const permissions = useUsagePermissions(all);
  const presentations = new Map(
    [...all].map(([id, presentation]) => {
      const config = presentation.serverConfig;
      if (!config) return [id, presentation] as const;
      const providers = config.providers.filter(
        ({ instanceId }) => config.settings.providerInstances[instanceId]?.usageAccess !== "denied",
      );
      return [id, { ...presentation, serverConfig: { ...config, providers } }] as const;
    }),
  );
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const gt = useGT();
  const m = useMessages();
  const pools = collectLimitPools(collectLimitAccounts(presentations), now);
  const quotaSources = collectHttpQuotaSources(presentations);
  const externalLinks = collectExternalUsageLinks(presentations, m);
  const hasBalances =
    pools.length > 0 ||
    quotaSources.some((source) =>
      source.quotaAccounts?.some((account) => account.windows.length > 0),
    );
  const hasPlans =
    permissions.enabled.length > 0 ||
    permissions.arkRows.some((row) => !row.onAllow) ||
    permissions.planRows.some((row) => row.allowed);
  const asking =
    !hasBalances && !hasPlans && (accessPrompts.length > 0 || permissions.planPrompts.length > 0);
  const prompts = asking
    ? [...accessPrompts, ...permissions.planPrompts, ...permissions.upgradeRows]
    : [];
  const planRows = asking ? [] : permissions.planRows;
  const arkRows = asking ? [] : permissions.arkRows;
  const notices = collectLimitNotices(presentations, m, false, prompts);
  const empty =
    !hasBalances &&
    !hasPlans &&
    planRows.length === 0 &&
    arkRows.length === 0 &&
    externalLinks.length === 0 &&
    notices.length === 0;
  return (
    <VibeBossUsageLimitsLayout
      renderHeader={renderHeader}
      permissions={permissions}
      asking={asking}
      off={empty && !asking && permissions.allOff}
    >
      {pools.map((pool) => (
        <UsageLimitLedger
          key={pool.driver}
          pool={pool}
          now={now}
          showMachine={presentations.size > 1}
        />
      ))}
      {quotaSources.map((source) => (
        <section key={source.key} className="space-y-2">
          <h2 className="text-base font-semibold">{source.label}</h2>
          {source.quotaAccounts?.map((account) => (
            <div key={account.id} className="space-y-1 border-t border-border/70 py-3">
              <h3 className="text-sm font-medium">{account.label}</h3>
              {account.windows.map((window) => {
                const remaining = remainingPercent(window);
                const reset = formatResetsIn(window, now, m);
                return (
                  <div
                    key={window.id}
                    className="flex justify-between gap-3 text-sm text-muted-foreground"
                  >
                    <span>{window.label}</span>
                    <span>
                      {showUsed
                        ? gt`${{ used: usageLimitDisplayPercent(remaining, true) }}% used`
                        : gt`${{ remaining }}% left`}
                      {reset ? ` · ${reset}` : ""}
                    </span>
                  </div>
                );
              })}
            </div>
          ))}
        </section>
      ))}
      {externalLinks.map((link) => (
        <section
          key={`${link.driver}:${link.url}`}
          className="flex flex-wrap items-center justify-between gap-3"
        >
          <div className="flex min-w-0 flex-1 items-center gap-3">
            {link.url === CHATGPT_USAGE_URL ? (
              <OpenAI className="size-5 shrink-0" aria-hidden="true" />
            ) : null}
            <div className="min-w-0 space-y-1">
              <h2 className="text-base font-semibold">{link.label}</h2>
              <p className="text-xs break-words text-muted-foreground">
                {link.accounts.join(", ")}
              </p>
              <p className="max-w-xl text-xs text-muted-foreground empty:hidden">
                <ExternalUsageMessage link={link} />
              </p>
            </div>
          </div>
          <ManageUsageButton link={link} />
        </section>
      ))}
      {prompts.length > 0 ? (
        <VibeBossUsageAccessQuestion prompts={prompts} permissions={permissions} />
      ) : empty ? (
        <p className="text-sm text-muted-foreground">{gt`No limits reported.`}</p>
      ) : null}
      <VibeBossPlanQuotaSection
        agents={planRows}
        now={now}
        environments={permissions.enabled}
        ark={arkRows}
        showMachine={permissions.connected.length > 1}
        refresh={refresh}
      />
      <LimitNotices notices={notices} />
    </VibeBossUsageLimitsLayout>
  );
}

function LimitNotices({ notices }: { readonly notices: readonly string[] }) {
  if (notices.length === 0) return null;
  return (
    <Alert variant="warning" controlAlignment="first-line">
      <AlertTriangleIcon />
      {notices.map((notice) => (
        <AlertTitle key={notice} className="break-words">
          {notice}
        </AlertTitle>
      ))}
    </Alert>
  );
}
