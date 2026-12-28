import type { EnvironmentPresentationWithProviders } from "@t3tools/client-runtime/state/presentation";
import { AuthOrchestrationReadScope, AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { planAgentName, planUsageAgent } from "@t3tools/contracts/vibebossPlanUsage";
import { useGT } from "gt-react";
import { ArrowLeftIcon, GaugeIcon, SlidersHorizontalIcon, XIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import bailianIcon from "~/assets/vibeboss-bailian.png";
import volcengineIcon from "~/assets/vibeboss-volcengine.svg";
import { cn } from "~/lib/utils";
import { acpInstanceIconSource } from "~/providerInstances";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentsWithScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import {
  UsageAccessGroup,
  UsageAccessQuestion,
  UsageAccessRow,
  useSaveUsageAccess,
  type UsageAccessPrompt,
} from "../usage/UsageAccessDialog";
import { readsUsage, usageDriverOrder } from "../usage/usageProviders";
import { useCliQuotaPreferences } from "./bailianQuotaPreferences";

export function useUsagePermissions(
  presentations: ReadonlyMap<EnvironmentId, EnvironmentPresentationWithProviders>,
) {
  const connected = [...presentations].flatMap(([environmentId, presentation]) => {
    if (presentation.connection.phase !== "connected") return [];
    const label = presentation.entry.target.label;
    const config = presentation.serverConfig;
    const supported = config?.vibebossPlanUsage === true;
    const agents = (config?.providers ?? [])
      .filter((provider) => provider.enabled)
      .flatMap(({ driver, instanceId, displayName }) => {
        const instance = config?.settings.providerInstances[instanceId];
        const plan = planUsageAgent(instance);
        if (!plan && !readsUsage(driver)) return [];
        const icon = plan ? acpInstanceIconSource(instance?.config) : undefined;
        return [
          {
            driver,
            instanceId,
            environmentId,
            environmentLabel: label,
            plan,
            supported:
              plan === "qoder" || plan === "qoder-cn"
                ? config?.vibebossQoderUsage === true
                : supported,
            iconKey: icon?.acpRegistryAgentId,
            iconUrl: icon?.acpRegistryIconUrl,
            name: instance?.displayName || displayName || (plan ? planAgentName(plan) : driver),
            allowed: instance?.usageAccess === "allowed",
            unasked: instance?.usageAccess === undefined,
          },
        ];
      })
      .sort(
        (a, b) =>
          Number(Boolean(a.plan)) - Number(Boolean(b.plan)) ||
          usageDriverOrder(a.driver) - usageDriverOrder(b.driver),
      );
    return [
      { environmentId, label, agents, supported, arkInstalled: config?.vibebossArkInstalled },
    ];
  });
  const managers = useEnvironmentsWithScope(connected, AuthProvidersManageScope);
  const readers = useEnvironmentsWithScope(connected, AuthOrchestrationReadScope);
  const bailian = useCliQuotaPreferences("bailian", readers);
  const ark = useCliQuotaPreferences("ark", readers);
  const arkRows = connected.flatMap(({ environmentId, label, arkInstalled }) => {
    if (arkInstalled === false || !readers.has(environmentId)) return [];
    const allowed = ark.enabled.includes(environmentId);
    if (!allowed && (!arkInstalled || ark.answered || !managers.has(environmentId))) return [];
    return [
      {
        environmentId,
        label,
        supported: arkInstalled === true,
        source: "ark" as const,
        onAllow: allowed ? undefined : () => ark.save(new Map([[environmentId, true]])),
      },
    ];
  });
  const enabled = connected.filter(
    ({ environmentId }) => readers.has(environmentId) && bailian.enabled.includes(environmentId),
  );
  const planRows = connected.flatMap(({ agents }) =>
    agents.flatMap((agent) =>
      agent.plan && (agent.allowed || agent.unasked) && readers.has(agent.environmentId)
        ? [{ ...agent, plan: agent.plan, canManage: managers.has(agent.environmentId) }]
        : [],
    ),
  );
  const planPrompts = planRows.filter(
    (agent) => agent.unasked && agent.canManage && agent.supported,
  );
  const upgradeRows = planRows.filter((agent) => agent.unasked && !agent.supported);
  const allOff =
    connected.length > 0 &&
    enabled.length === 0 &&
    arkRows.length === 0 &&
    connected.every(({ agents }) => agents.every((agent) => !agent.allowed));
  return {
    connected,
    managers,
    readers,
    enabled,
    allOff,
    bailian,
    ark,
    arkRows,
    planRows,
    planPrompts,
    upgradeRows,
  };
}

type Permissions = ReturnType<typeof useUsagePermissions>;

function CliRow({
  ark = false,
  environmentLabel,
  checked,
  disabled,
  onToggle,
}: {
  readonly ark?: boolean;
  readonly environmentLabel?: string | undefined;
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly onToggle: (checked: boolean) => void;
}) {
  const gt = useGT();
  return (
    <UsageAccessRow
      icon={<img src={ark ? volcengineIcon : bailianIcon} alt="" className="size-5 shrink-0" />}
      label={ark ? gt`Volcengine Ark` : gt`Alibaba Cloud Bailian`}
      description={
        ark
          ? gt`arkcli sign-in status and Coding Plan quota`
          : gt`bl sign-in status and Token Plan quota`
      }
      environmentLabel={environmentLabel}
      checked={checked}
      disabled={disabled}
      onToggle={onToggle}
    />
  );
}

export function VibeBossUsageAccessQuestion({
  prompts,
  permissions,
}: {
  readonly prompts: readonly UsageAccessPrompt[];
  readonly permissions: Permissions;
}) {
  const [selected, setSelected] = useState<ReadonlySet<EnvironmentId>>(() => new Set());
  const [arkSelected, setArkSelected] = useState<ReadonlySet<EnvironmentId>>(() => new Set());
  const ids = [...new Set(prompts.map((prompt) => prompt.environmentId))];
  const arkIds = ids.filter((id) =>
    permissions.connected.some((env) => env.environmentId === id && env.arkInstalled),
  );
  const has = (set: ReadonlySet<EnvironmentId>, id: EnvironmentId) =>
    permissions.readers.has(id) && set.has(id);
  const toggle = (set: ReadonlySet<EnvironmentId>, id: EnvironmentId, on: boolean) => {
    const next = new Set(set);
    if (on) next.add(id);
    else next.delete(id);
    return next;
  };
  return (
    <UsageAccessQuestion
      prompts={prompts}
      extra={{
        anySelected:
          ids.some((id) => has(selected, id)) || arkIds.some((id) => has(arkSelected, id)),
        onAnswered: (allow) => {
          permissions.bailian.save(new Map(ids.map((id) => [id, allow && has(selected, id)])));
          if (arkIds.length)
            permissions.ark.save(new Map(arkIds.map((id) => [id, allow && has(arkSelected, id)])));
        },
        renderRow: (id, saving, label) => (
          <>
            <CliRow
              environmentLabel={label}
              disabled={saving || !permissions.readers.has(id)}
              checked={has(selected, id)}
              onToggle={(on) => setSelected(toggle(selected, id, on))}
            />
            {arkIds.includes(id) && (
              <CliRow
                ark
                environmentLabel={label}
                disabled={saving || !permissions.readers.has(id)}
                checked={has(arkSelected, id)}
                onToggle={(on) => setArkSelected(toggle(arkSelected, id, on))}
              />
            )}
          </>
        ),
      }}
    />
  );
}

function UsagePermissionsPanel({
  permissions,
  onClose,
}: {
  readonly permissions: Permissions;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { connected, managers, readers, bailian } = permissions;
  const { save, saving } = useSaveUsageAccess();
  const refresh = useAtomCommand(serverEnvironment.refreshProviders, { reportFailure: false });
  const update = async (prompt: UsageAccessPrompt, checked: boolean) => {
    if (!(await save([prompt], () => checked))) return;
    bailian.save();
    if (checked && !prompt.plan) {
      void refresh({
        environmentId: prompt.environmentId,
        input: { instanceId: prompt.instanceId, limitsOnly: true, fresh: true },
      });
    }
  };
  const panelRef = useRef<HTMLElement>(null);
  const dismiss = useEffectEvent(onClose);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focus the visible panel and dismiss it before the enclosing usage dialog handles Escape
  useEffect(() => {
    panelRef.current?.focus();
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented) return;
      if (
        event.target instanceof Element &&
        event.target.closest('[role="alertdialog"], [role="dialog"]:not([data-app-modal])')
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      dismiss();
    }
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, []);

  return (
    <aside
      ref={panelRef}
      tabIndex={-1}
      id="usage-permissions"
      aria-label={gt`Usage permissions`}
      className="flex min-h-0 w-full min-w-0 flex-col outline-none @min-[55rem]/usage:w-90 @min-[55rem]/usage:shrink-0 @min-[55rem]/usage:border-s"
    >
      <div className="flex min-h-12 items-center gap-2 border-b px-3 py-2 @min-[55rem]/usage:justify-between @min-[55rem]/usage:border-0 @min-[55rem]/usage:ps-4">
        <div className="@min-[55rem]/usage:hidden">
          <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label={gt`Back to limits`}>
            <ArrowLeftIcon />
          </Button>
        </div>
        <h2 className="text-sm font-medium @min-[55rem]/usage:text-base @min-[55rem]/usage:font-semibold">{gt`Usage permissions`}</h2>
        <div className="@max-[55rem]/usage:hidden">
          <Button
            variant="ghost-muted"
            size="icon-sm"
            onClick={onClose}
            aria-label={gt`Close usage permissions`}
          >
            <XIcon />
          </Button>
        </div>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <div className="mx-auto flex max-w-md flex-col gap-4 px-4 pb-6 @max-[55rem]/usage:pt-5">
          <p className="text-sm text-muted-foreground @min-[55rem]/usage:text-xs">{gt`Changes apply immediately. Turning off access stops reading that information.`}</p>
          {connected.map(({ environmentId, label, agents, arkInstalled }) => {
            const environmentLabel = connected.length > 1 ? label : undefined;
            const readOnly = !managers.has(environmentId);
            return (
              <UsageAccessGroup
                key={environmentId}
                panel
                prompts={agents}
                environmentLabel={environmentLabel}
                checked={(prompt) =>
                  agents.some((agent) => agent.instanceId === prompt.instanceId && agent.allowed)
                }
                disabled={saving || readOnly}
                onToggle={(prompt, checked) => void update(prompt, checked)}
              >
                <CliRow
                  environmentLabel={environmentLabel}
                  checked={bailian.enabled.includes(environmentId)}
                  disabled={readOnly || !readers.has(environmentId)}
                  onToggle={(allowed) => bailian.save(new Map([[environmentId, allowed]]))}
                />
                {arkInstalled && (
                  <CliRow
                    ark
                    environmentLabel={environmentLabel}
                    checked={permissions.ark.enabled.includes(environmentId)}
                    disabled={readOnly || !readers.has(environmentId)}
                    onToggle={(allowed) =>
                      permissions.ark.save(new Map([[environmentId, allowed]]))
                    }
                  />
                )}
              </UsageAccessGroup>
            );
          })}
        </div>
      </ScrollArea>
    </aside>
  );
}

export type UsageLimitsHeader = (permissions: ReactNode, disableRefresh: boolean) => ReactNode;

export function VibeBossUsageLimitsLayout({
  renderHeader,
  permissions,
  asking,
  off,
  children,
}: {
  readonly renderHeader: UsageLimitsHeader;
  readonly permissions: Permissions;
  readonly asking: boolean;
  readonly off: boolean;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const canEdit = !asking && permissions.connected.length > 0;
  const editing = canEdit && open;
  const close = () => {
    setOpen(false);
    requestAnimationFrame(() => trigger.current?.focus());
  };
  const button = canEdit ? (
    <Button
      ref={trigger}
      variant={editing ? "secondary" : "ghost-muted"}
      size="sm"
      aria-controls="usage-permissions"
      aria-expanded={editing}
      aria-label={gt`Usage permissions`}
      onClick={() => (editing ? close() : setOpen(true))}
    >
      <SlidersHorizontalIcon />
      <span className="@max-md/usage-header:hidden">{gt`Usage permissions`}</span>
      <span className="hidden @max-md/usage-header:inline">{gt`Permissions`}</span>
    </Button>
  ) : null;

  return (
    <div className="@container/usage flex min-h-0 min-w-0 flex-1 flex-col">
      <div className={cn(editing && "@max-[55rem]/usage:hidden")}>
        {renderHeader(button, asking || off)}
      </div>
      <div className="flex min-h-0 min-w-0 flex-1">
        <div
          className={cn("@container-size min-w-0 flex-1", editing && "@max-[55rem]/usage:hidden")}
        >
          <ScrollArea observeContent>
            <div className="@container/limits flex min-h-[100cqh] flex-col gap-6 px-4 pt-5 pb-6 @min-[40rem]/usage:px-5">
              {off ? (
                <section className="m-auto flex flex-col items-center gap-3">
                  <GaugeIcon className="size-7 text-muted-foreground" aria-hidden />
                  <h2 className="text-base font-medium">{gt`Usage access is off`}</h2>
                  {!editing && (
                    <Button variant="outline" onClick={() => setOpen(true)}>
                      <SlidersHorizontalIcon />
                      {gt`Usage permissions`}
                    </Button>
                  )}
                </section>
              ) : (
                children
              )}
            </div>
          </ScrollArea>
        </div>
        {editing && <UsagePermissionsPanel permissions={permissions} onClose={close} />}
      </div>
    </div>
  );
}
