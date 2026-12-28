import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ProviderUsageAccess,
  type VibeBossPlanAgent,
  withProviderUsageAccess,
} from "@t3tools/contracts/providerInstance";
import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import { usageAccessReadsLabel } from "@t3tools/client-runtime/state/usage-access";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { T, useGT, useMessages } from "gt-react";
import { MonitorIcon } from "lucide-react";
import { type ReactNode, useContext, useState } from "react";

import { cn } from "~/lib/utils";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { SettingsGroup } from "../settings/SettingsGroup";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";

export interface UsageAccessPrompt {
  readonly environmentId: EnvironmentId;
  /** Shown only when the prompt spans environments. */
  readonly environmentLabel: string;
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly plan?: VibeBossPlanAgent | undefined;
  readonly supported?: boolean;
  readonly iconKey?: string | undefined;
  readonly iconUrl?: string | undefined;
  readonly name?: string;
}

const promptKey = (prompt: UsageAccessPrompt) => `${prompt.environmentId}\0${prompt.instanceId}`;

function planAccessDescription(plan: VibeBossPlanAgent, gt: ReturnType<typeof useGT>) {
  if (plan === "qoder" || plan === "qoder-cn")
    return gt`Run the installed CLI to check sign-in and credits`;
  return plan === "kimi-code"
    ? gt`Kimi Code sign-in and subscription limits`
    : gt`Qwen subscription sign-in and weekly credits`;
}

export function useSaveUsageAccess() {
  const gt = useGT();
  const registry = useContext(RegistryContext);
  const mutateProviderInstance = useAtomCommand(serverEnvironment.mutateProviderInstance, {
    reportFailure: false,
  });
  const [saving, setSaving] = useState(false);

  const save = async (
    prompts: readonly UsageAccessPrompt[],
    selected: (prompt: UsageAccessPrompt) => boolean,
  ) => {
    const configs = prompts.map((prompt) =>
      registry.get(serverEnvironment.configValueAtom(prompt.environmentId)),
    );
    // A save rewrites the instance from its saved settings, so it waits until they have loaded.
    if (configs.some((config) => config === null)) {
      toastManager.add({ type: "error", title: gt`Could not save usage access` });
      return false;
    }
    setSaving(true);
    const results = await Promise.all(
      prompts.map((prompt, index) => {
        const access: ProviderUsageAccess = selected(prompt) ? "allowed" : "denied";
        const config = configs[index];
        return mutateProviderInstance({
          environmentId: prompt.environmentId,
          input: {
            patch: {},
            providerInstanceMutation: {
              operation: "upsert",
              instanceId: prompt.instanceId,
              instance: withProviderUsageAccess(
                config?.settings.providerInstances[prompt.instanceId],
                prompt.driver,
                access,
              ),
            },
          },
        });
      }),
    );
    setSaving(false);
    const failure = results.find(
      (result) => result._tag === "Failure" && !isAtomCommandInterrupted(result),
    );
    if (failure !== undefined && failure._tag === "Failure") {
      const cause = squashAtomCommandFailure(failure);
      toastManager.add({
        type: "error",
        title: gt`Could not save usage access`,
        ...(cause instanceof Error ? { description: cause.message } : {}),
      });
    }
    return results.every((result) => result._tag === "Success");
  };
  return { save, saving };
}

interface ExtraChoices {
  readonly renderRow: (
    environmentId: EnvironmentId,
    disabled: boolean,
    label?: string,
  ) => ReactNode;
  readonly anySelected: boolean;
  readonly onAnswered: (allow: boolean) => void;
}

function useUsageAccessChoices(
  prompts: readonly UsageAccessPrompt[],
  onAnswered: (allow: boolean) => void,
  extraSelected = false,
) {
  const { save, saving } = useSaveUsageAccess();
  const [choices, setChoices] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const toggle = (prompt: UsageAccessPrompt, checked: boolean) =>
    setChoices((current) => new Map(current).set(promptKey(prompt), checked));
  const selected = (prompt: UsageAccessPrompt) => choices.get(promptKey(prompt)) ?? !prompt.plan;
  const declined = new Set(prompts.filter((prompt) => !selected(prompt)).map(promptKey));
  const answer = async (allowSelected: boolean) => {
    const saved = await save(
      prompts.filter((prompt) => !prompt.plan || prompt.supported),
      (prompt) => allowSelected && selected(prompt),
    );
    if (saved) onAnswered(allowSelected);
  };

  return {
    declined,
    toggle,
    saving,
    answer,
    noneSelected: !extraSelected && prompts.every((prompt) => declined.has(promptKey(prompt))),
  };
}

type UsageAccessChoices = ReturnType<typeof useUsageAccessChoices>;

function usePromptLabels(prompts: readonly UsageAccessPrompt[]) {
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  return prompts.map((prompt) => {
    const snapshot = presentations
      .get(prompt.environmentId)
      ?.serverConfig?.providers.find((provider) => provider.instanceId === prompt.instanceId);
    return {
      prompt,
      key: promptKey(prompt),
      accentColor: snapshot?.accentColor,
      label:
        prompt.plan && prompt.name
          ? prompt.name
          : resolveProviderInstanceDisplayName(
              snapshot ?? { instanceId: prompt.instanceId, driver: prompt.driver },
            ),
    };
  });
}

export function UsageAccessRow({
  icon,
  label,
  description,
  checked,
  disabled,
  onToggle,
  environmentLabel,
  interactiveRow = true,
}: {
  readonly interactiveRow?: boolean;
  readonly icon: ReactNode;
  readonly label: string;
  readonly description: string;
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly onToggle: (checked: boolean) => void;
  readonly environmentLabel?: string | undefined;
}) {
  const Row = interactiveRow ? "label" : "div";
  return (
    <Row
      className={cn(
        "flex min-w-0 items-center gap-3 py-3",
        interactiveRow && !disabled && "cursor-pointer",
      )}
    >
      {icon}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5 [overflow-wrap:anywhere]">
        <span className="text-sm font-medium">{label}</span>
        <span className="text-xs text-muted-foreground">{description}</span>
      </span>
      <Switch
        aria-label={environmentLabel ? `${environmentLabel} ${label}` : label}
        checked={checked}
        disabled={disabled}
        onCheckedChange={(checked) => onToggle(Boolean(checked))}
      />
    </Row>
  );
}

export function UsageAccessGroup({
  prompts,
  environmentLabel,
  checked,
  disabled,
  onToggle,
  children,
  panel = false,
}: {
  readonly prompts: readonly UsageAccessPrompt[];
  readonly environmentLabel?: string | undefined;
  readonly checked: (prompt: UsageAccessPrompt) => boolean;
  readonly disabled: boolean;
  readonly onToggle: (prompt: UsageAccessPrompt, checked: boolean) => void;
  readonly children?: ReactNode;
  readonly panel?: boolean;
}) {
  const m = useMessages();
  const agents = usePromptLabels(prompts);
  const gt = useGT();
  return (
    <section className="flex min-w-0 flex-col gap-2" aria-label={environmentLabel}>
      {environmentLabel && !children ? (
        <h3 className="px-1 text-xs font-medium text-muted-foreground">{environmentLabel}</h3>
      ) : environmentLabel ? (
        <h3 className="flex items-center gap-2 text-sm font-semibold [overflow-wrap:anywhere]">
          <MonitorIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <bdi>{environmentLabel}</bdi>
        </h3>
      ) : null}
      <SettingsGroup
        variant={panel ? "plain" : "grouped"}
        className={panel ? "divide-y divide-border/50" : "*:px-3.5"}
      >
        {agents.map(({ prompt, key, label, accentColor }) => (
          <UsageAccessRow
            key={key}
            icon={
              <ProviderInstanceIcon
                driverKind={prompt.driver}
                acpRegistryAgentId={prompt.iconKey ?? prompt.plan}
                acpRegistryIconUrl={prompt.iconUrl}
                displayName={label}
                accentColor={accentColor}
              />
            }
            label={label}
            interactiveRow={children != null}
            environmentLabel={children != null ? environmentLabel : undefined}
            description={
              prompt.plan
                ? !prompt.supported
                  ? gt`Update VibeBoss on this computer to check subscription limits.`
                  : planAccessDescription(prompt.plan, gt)
                : usageAccessReadsLabel(prompt.driver, m)
            }
            checked={checked(prompt)}
            disabled={disabled || (Boolean(prompt.plan) && !prompt.supported)}
            onToggle={(value) => onToggle(prompt, value)}
          />
        ))}
        {children}
      </SettingsGroup>
    </section>
  );
}

function UsageAccessRows({
  prompts,
  declined,
  disabled,
  onToggle,
  extra,
}: {
  readonly prompts: readonly UsageAccessPrompt[];
  readonly declined: ReadonlySet<string>;
  readonly disabled: boolean;
  readonly onToggle: (prompt: UsageAccessPrompt, checked: boolean) => void;
  readonly extra?: ExtraChoices | undefined;
}) {
  const environments = [...new Set(prompts.map((prompt) => prompt.environmentId))];
  return (
    <div
      className={cn(
        "grid gap-4",
        extra &&
          environments.length > 1 &&
          "@min-[48rem]/access:grid-cols-2 @min-[48rem]/access:gap-6",
      )}
    >
      {environments.map((environmentId) => {
        const group = prompts.filter((prompt) => prompt.environmentId === environmentId);
        const label = environments.length > 1 ? group[0]?.environmentLabel : undefined;
        return (
          <UsageAccessGroup
            key={environmentId}
            prompts={group}
            environmentLabel={label}
            checked={(prompt) => !declined.has(promptKey(prompt))}
            disabled={disabled}
            onToggle={onToggle}
          >
            {extra?.renderRow(environmentId, disabled, label)}
          </UsageAccessGroup>
        );
      })}
    </div>
  );
}

function UsageAccessTitle() {
  return <T>Usage read permissions</T>;
}

function UsageAccessIntro({ multiple }: { readonly multiple: boolean }) {
  return (
    <>
      <T>When you click “Allow”, VibeBoss reads only the information you select.</T>
      <br />
      {multiple ? (
        <T>
          Grant access separately for each computer. It applies to all projects on that computer.
        </T>
      ) : (
        <T>Access applies to all projects on this computer.</T>
      )}
    </>
  );
}

function UsageAccessActions({ choices }: { readonly choices: UsageAccessChoices }) {
  return (
    <>
      <Button
        variant="outline"
        disabled={choices.saving}
        onClick={() => void choices.answer(false)}
      >
        <T>Don't allow</T>
      </Button>
      <Button
        disabled={choices.saving || choices.noneSelected}
        onClick={() => void choices.answer(true)}
      >
        <T>Allow</T>
      </Button>
    </>
  );
}

/** Ask before showing history, or on Limits when no account has reported a balance yet. */
export function UsageAccessQuestion({
  prompts,
  extra,
}: {
  readonly prompts: readonly UsageAccessPrompt[];
  readonly extra?: ExtraChoices;
}) {
  const multiple = new Set(prompts.map((prompt) => prompt.environmentId)).size > 1;
  const choices = useUsageAccessChoices(
    prompts,
    (allow) => extra?.onAnswered(allow),
    extra?.anySelected,
  );
  return (
    <section
      aria-labelledby="usage-access-title"
      className={cn(
        "mx-auto flex w-full max-w-sm flex-col justify-center gap-5 only:min-h-[min(34rem,70vh)]",
        extra && multiple && "@min-[48rem]/limits:max-w-[49.5rem]",
        extra && "@container/access my-auto",
      )}
    >
      <div className="flex flex-col gap-1">
        <h2 id="usage-access-title" className="text-xl leading-snug font-semibold">
          <UsageAccessTitle />
        </h2>
        <p className="text-sm text-muted-foreground">
          <UsageAccessIntro multiple={multiple} />
        </p>
      </div>
      <UsageAccessRows
        prompts={prompts}
        declined={choices.declined}
        disabled={choices.saving}
        onToggle={choices.toggle}
        extra={extra}
      />
      <div className="flex justify-end gap-2">
        <UsageAccessActions choices={choices} />
      </div>
    </section>
  );
}

/** Asks for one agent from outside the Usage page. Closing without an answer asks again next time. */
export function UsageAccessDialog({
  prompts,
  onOpenChange,
}: {
  readonly prompts: readonly UsageAccessPrompt[];
  readonly onOpenChange: (open: boolean) => void;
}) {
  const choices = useUsageAccessChoices(prompts, () => onOpenChange(false));
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            <UsageAccessTitle />
          </DialogTitle>
          <DialogDescription>
            <UsageAccessIntro multiple={false} />
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <UsageAccessRows
            prompts={prompts}
            declined={choices.declined}
            disabled={choices.saving}
            onToggle={choices.toggle}
          />
        </DialogPanel>
        <DialogFooter>
          <UsageAccessActions choices={choices} />
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
