import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ProviderInstanceConfig,
  ProviderInstanceEnvironmentVariable,
  ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { T, useGT, Var } from "gt-react";
import { XIcon } from "lucide-react";
import { useId, useState } from "react";

import {
  useEnvironmentSettings,
  usePersistEnvironmentProviderInstanceMutation,
} from "../../hooks/useSettings";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import {
  nextProviderEnvironmentWithFieldSecret,
  nextProviderEnvironmentWithFieldValue,
} from "@t3tools/client-runtime/provider-environment-variables";
import { SecretSourceInput, useSecretSources } from "./SecretSourceInput";
import { SettingsRow } from "./settingsLayout";

export function VibeBossAgentKey({
  token,
  provider,
  environmentId,
  instanceId,
  variableName,
  keysUrl,
}: {
  readonly token: boolean;
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly variableName: string;
  readonly keysUrl: string;
  readonly provider: ServerProvider | undefined;
}) {
  const gt = useGT();
  const inputId = useId();
  const instance = useEnvironmentSettings(
    environmentId,
    (settings) => settings.providerInstances[instanceId],
  );
  const persist = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const sources = useSecretSources(environmentId);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const refresh = useAtomCommand(serverEnvironment.refreshProviders, { reportFailure: false });
  const field = {
    name: variableName,
    label: token ? gt`Personal access token` : gt`DeepSeek API key`,
    sensitive: true,
  };
  const variable = instance?.environment?.find((candidate) => candidate.name === variableName);
  const saved = variable !== undefined;

  async function save(environment: ReadonlyArray<ProviderInstanceEnvironmentVariable>) {
    if (!instance || saving || !readEnvironmentScope(environmentId, AuthProvidersManageScope)) {
      return;
    }
    const { environment: _omit, ...rest } = instance;
    const next: ProviderInstanceConfig = environment.length > 0 ? { ...rest, environment } : rest;
    setSaving(true);
    const result = await persist({ operation: "upsert", instanceId, instance: next });
    setSaving(false);
    setFailed(result._tag !== "Success");
    if (result._tag !== "Success" || (!token && environment.length === 0)) return;
    setVerifying(true);
    await refresh({
      environmentId,
      input: { instanceId, fresh: true, ...(token ? { refreshModels: true } : {}) },
    });
    setVerifying(false);
  }

  const verdict = !saved || !provider?.installed ? null : provider.auth.status;

  return (
    <SettingsRow
      title={<label htmlFor={inputId}>{token ? field.label : <T>DeepSeek API key</T>}</label>}
      description={
        token ? (
          <a className="underline" href={keysUrl} target="_blank" rel="noreferrer">
            <T>Get a personal access token</T>
          </a>
        ) : (
          <T>
            Saved to this provider as{" "}
            <code>
              <Var>{variableName}</Var>
            </code>
            .{" "}
            <a className="underline" href={keysUrl} target="_blank" rel="noreferrer">
              Get an API key
            </a>
          </T>
        )
      }
      status={
        failed ? (
          <span role="alert" className="text-destructive">
            {token ? (
              gt`Could not save the token. Try again.`
            ) : (
              <T>Could not save the API key. Try again.</T>
            )}
          </span>
        ) : token ? (
          <span role="status">
            {verifying ? gt`Refreshing models…` : saved ? gt`Token saved` : null}
          </span>
        ) : verdict === "unauthenticated" && !verifying ? (
          <span role="alert" className="text-destructive">
            <T>DeepSeek rejected this API key. Check it and save again.</T>
          </span>
        ) : (
          <span
            role="status"
            className={verdict === "authenticated" && !verifying ? "text-success-foreground" : ""}
          >
            {verifying
              ? gt`Verifying the API key…`
              : verdict === "authenticated"
                ? gt`API key verified`
                : verdict === "unknown"
                  ? gt`API key saved. Could not verify it right now; check again later.`
                  : saved
                    ? gt`API key saved`
                    : gt`API key not set`}
          </span>
        )
      }
      control={
        <div className="flex w-full min-w-0 items-center gap-2 @min-[32rem]/settings-row:w-64">
          <SecretSourceInput
            id={inputId}
            size="sm"
            className="min-w-0 flex-1"
            value={variable?.valueRedacted ? "" : (variable?.value ?? "")}
            configured={variable?.valueRedacted === true}
            disabled={!instance || !canManage || saving}
            placeholder={token ? gt`Enter token` : "sk-…"}
            spellCheck={false}
            aria-label={field.label}
            sources={sources}
            environmentId={environmentId}
            onCommit={(value) =>
              void save(nextProviderEnvironmentWithFieldValue(instance?.environment, field, value))
            }
            onSecretChange={(secret) =>
              void save(
                nextProviderEnvironmentWithFieldSecret(instance?.environment, field, secret),
              )
            }
          />
          {saved && canManage ? (
            <Button
              type="button"
              size="icon-sm"
              variant="ghost-destructive"
              disabled={saving}
              onClick={() =>
                void save(
                  (instance?.environment ?? []).filter(
                    (candidate) => candidate.name !== variableName,
                  ),
                )
              }
              aria-label={token ? gt`Clear personal access token` : gt`Clear DeepSeek API key`}
            >
              <XIcon className="size-3.5" />
            </Button>
          ) : null}
        </div>
      }
    />
  );
}
