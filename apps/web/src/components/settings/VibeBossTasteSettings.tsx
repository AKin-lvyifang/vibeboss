import {
  type EnvironmentId,
  isSecretReference,
  type JudgeTest,
  type ProviderInstanceId,
  type SecretReference,
  VibeBossJudgeModel,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { useNavigate } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { readLocalApi } from "../../localApi";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { textGeneratorDisplayName } from "../../textGenerators";
import { Badge } from "../ui/badge";
import { Button, InlineButton } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { SecretSourceInput, useSecretSources } from "./SecretSourceInput";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const SYSTEMONE_DEFAULTS = { baseUrl: "https://console.nace.ai", model: "drex-max-v1.2" };
/** Where SystemOne keys come from; new accounts start with free credit. */
const SYSTEMONE_SIGNUP_URL = "https://console.nace.ai";

const decodeJudgeModel = Schema.decodeUnknownOption(VibeBossJudgeModel);
type JudgeModel = typeof VibeBossJudgeModel.Type;
type Protocol = "off" | JudgeModel["protocol"];
type JudgeError = NonNullable<(typeof JudgeTest.Type)["error"]>;

/** VibeBoss: what picks taste memory for a turn, short enough for a chip. */
export function useJudgeModelLabel(environmentId: EnvironmentId): string {
  const gt = useGT();
  const messages = useMessages();
  const settings = useEnvironmentSettings(environmentId);
  const saved = settings.judgeModel;
  if (saved === null) return gt`Matched by keywords`;
  if (saved.model !== "") return saved.model;
  if (saved.protocol === "systemone") return "SystemOne";
  const generator = settings.textGenerators[saved.generatorId as ProviderInstanceId];
  return generator ? textGeneratorDisplayName(generator, messages) : saved.generatorId;
}

interface Draft {
  readonly protocol: Protocol;
  readonly baseUrl: string;
  readonly systemOneModel: string;
  readonly key: string | SecretReference;
  /** Remove the saved key on save; an empty field otherwise keeps it. */
  readonly clearKey: boolean;
  readonly generatorId: string;
  readonly generatorModel: string;
}

function draftOf(saved: JudgeModel | null, suggestSystemOne: boolean): Draft {
  return {
    protocol: saved?.protocol ?? (suggestSystemOne ? "systemone" : "off"),
    baseUrl: saved?.protocol === "systemone" ? saved.baseUrl : SYSTEMONE_DEFAULTS.baseUrl,
    systemOneModel: saved?.protocol === "systemone" ? saved.model : SYSTEMONE_DEFAULTS.model,
    key: saved?.protocol === "systemone" && isSecretReference(saved.apiKey) ? saved.apiKey : "",
    clearKey: false,
    generatorId: saved?.protocol === "openaiCompatible" ? saved.generatorId : "",
    generatorModel: saved?.protocol === "openaiCompatible" ? saved.model : "",
  };
}

type TestState =
  | { readonly kind: "idle" }
  | { readonly kind: "testing" }
  | { readonly kind: "ok"; readonly latencyMs: number }
  | { readonly kind: "failed"; readonly error: JudgeError | null };

function useJudgeErrorLabel() {
  const gt = useGT();
  return (error: JudgeError | null) => {
    switch (error) {
      case "unconfigured":
        return gt`Not set up yet.`;
      case "timeout":
        return gt`Timed out.`;
      case "busy":
        return gt`The service is busy. Try again later.`;
      case "auth":
        return gt`The API key was rejected.`;
      case "invalid":
        return gt`The service gave an answer that could not be read.`;
      default:
        return gt`Could not reach the service.`;
    }
  };
}

/** The model that picks which taste memory entries a turn needs; tag matching when unset. */
export function JudgeModelSettings(props: {
  readonly environmentId: EnvironmentId;
  readonly readOnly: boolean;
  /** Search lands here; a second copy on the page leaves it off. */
  readonly searchable?: boolean;
  readonly hideTitle?: boolean;
  readonly titleAction?: ReactNode;
  /** Start on SystemOne when nothing is set, for someone who came here to turn it on. */
  readonly suggestSystemOne?: boolean;
}) {
  const saved = useEnvironmentSettings(props.environmentId, (settings) => settings.judgeModel);
  // A save from any copy of this form starts every copy over from what was saved.
  return <JudgeModelForm key={JSON.stringify(saved ?? null)} {...props} />;
}

function JudgeModelForm({
  environmentId,
  readOnly,
  searchable = true,
  hideTitle = false,
  titleAction,
  suggestSystemOne = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly readOnly: boolean;
  readonly searchable?: boolean | undefined;
  readonly hideTitle?: boolean | undefined;
  readonly titleAction?: ReactNode;
  readonly suggestSystemOne?: boolean | undefined;
}) {
  const navigate = useNavigate();
  const gt = useGT();
  const messages = useMessages();
  const setting = useSearchableSetting();
  const settings = useEnvironmentSettings(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const secretSources = useSecretSources(environmentId);
  const judgeTest = useAtomCommand(vibeBossEnvironment.judgeTest, { reportFailure: false });
  const errorLabel = useJudgeErrorLabel();
  const saved = settings.judgeModel;
  const [draft, setDraft] = useState(() => draftOf(saved, suggestSystemOne));
  const [keyValid, setKeyValid] = useState(true);
  const [test, setTest] = useState<TestState>({ kind: "idle" });
  const generators = Object.entries(settings.textGenerators) as Array<
    [ProviderInstanceId, (typeof settings.textGenerators)[ProviderInstanceId]]
  >;

  // A saved literal key arrives redacted: sending the marker back keeps it, an empty one clears it.
  const storedKey =
    saved?.protocol === "systemone" && typeof saved.apiKey === "string" ? saved.apiKey : "";
  const apiKey = draft.clearKey
    ? ""
    : typeof draft.key === "string"
      ? draft.key.trim() || storedKey
      : draft.key;
  const next: Option.Option<JudgeModel | null> =
    draft.protocol === "off"
      ? Option.some(null)
      : draft.protocol === "systemone"
        ? decodeJudgeModel({
            protocol: "systemone",
            baseUrl: draft.baseUrl.trim(),
            model: draft.systemOneModel.trim(),
            apiKey,
          })
        : decodeJudgeModel({
            protocol: "openaiCompatible",
            generatorId: draft.generatorId,
            model: draft.generatorModel.trim(),
          });
  const dirty = Option.isNone(next) || JSON.stringify(next.value) !== JSON.stringify(saved ?? null);
  const canSave = dirty && keyValid && Option.isSome(next) && !readOnly;

  const set = (patch: Partial<Draft>) => {
    setDraft({ ...draft, ...patch });
    setTest({ kind: "idle" });
  };

  const save = () => {
    if (!canSave) return;
    updateSettings(
      { judgeModel: next.value },
      { onSaved: () => setDraft((current) => ({ ...current, key: "", clearKey: false })) },
    );
  };

  const runTest = async () => {
    setTest({ kind: "testing" });
    const result = await judgeTest({ environmentId, input: {} });
    setTest(
      result._tag === "Success" && result.value.ok
        ? { kind: "ok", latencyMs: result.value.latencyMs }
        : {
            kind: "failed",
            error: result._tag === "Success" ? (result.value.error ?? null) : null,
          },
    );
  };

  const field = (label: string, input: ReactNode) => (
    <SettingsRow title={label} control={<div className="w-full sm:w-72">{input}</div>} />
  );

  const openSignup = () => {
    const api = readLocalApi();
    if (api) void api.shell.openExternal(SYSTEMONE_SIGNUP_URL).catch(() => undefined);
    else window.open(SYSTEMONE_SIGNUP_URL, "_blank", "noopener,noreferrer");
  };

  return (
    <>
      <SettingsSection
        {...(searchable ? setting("judge-model") : { title: setting("judge-model").title })}
        hideTitle={hideTitle}
        titleAction={titleAction}
      >
        <SettingsRow
          title={gt`Protocol`}
          control={
            <ToggleGroup
              value={[draft.protocol]}
              disabled={readOnly}
              onValueChange={(value) => {
                const protocol = value[0];
                if (
                  protocol === "off" ||
                  protocol === "systemone" ||
                  protocol === "openaiCompatible"
                )
                  set({ protocol });
              }}
              aria-label={gt`Judge model protocol`}
            >
              <Toggle value="off">
                <T context="judge model not used">Off</T>
              </Toggle>
              <Toggle value="systemone">
                SystemOne
                {/* Seen, not read out: the option keeps its plain name. */}
                <Badge variant="info" size="sm" aria-hidden>
                  <T context="badge on the suggested judge model option">Recommended</T>
                </Badge>
              </Toggle>
              <Toggle value="openaiCompatible">
                <T>OpenAI compatible</T>
              </Toggle>
            </ToggleGroup>
          }
        />
        {draft.protocol === "systemone" ? (
          <>
            {field(
              gt`Endpoint`,
              <Input
                size="sm"
                aria-label={gt`Endpoint`}
                placeholder={gt`Enter the endpoint`}
                spellCheck={false}
                disabled={readOnly}
                value={draft.baseUrl}
                onChange={(event) => set({ baseUrl: event.target.value })}
              />,
            )}
            {field(
              gt`Model`,
              <Input
                size="sm"
                aria-label={gt`Model`}
                placeholder={gt`Enter the model name`}
                spellCheck={false}
                disabled={readOnly}
                value={draft.systemOneModel}
                onChange={(event) => set({ systemOneModel: event.target.value })}
              />,
            )}
            {field(
              gt`API Key`,
              <div className="flex items-center gap-2">
                <SecretSourceInput
                  size="sm"
                  aria-label={gt`API Key`}
                  placeholder={draft.clearKey ? gt`Cleared when you save` : gt`Enter API Key`}
                  disabled={readOnly}
                  value={draft.key}
                  configured={storedKey !== "" && !draft.clearKey}
                  sources={secretSources}
                  onChange={(event) => set({ key: event.target.value, clearKey: false })}
                  onSecretChange={(secret) => set({ key: secret ?? "", clearKey: false })}
                  onValidityChange={setKeyValid}
                />
                {storedKey !== "" ? (
                  <Button
                    size="sm"
                    variant={draft.clearKey ? "ghost" : "ghost-destructive"}
                    disabled={readOnly}
                    onClick={() => set({ key: "", clearKey: !draft.clearKey })}
                  >
                    {draft.clearKey ? (
                      <T context="undo clearing the saved API key">Keep</T>
                    ) : (
                      <T context="remove the saved API key">Clear</T>
                    )}
                  </Button>
                ) : null}
              </div>,
            )}
          </>
        ) : null}
        {draft.protocol === "openaiCompatible" ? (
          <>
            {field(
              gt`Text generator`,
              generators.length === 0 ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void navigate({ to: "/settings/providers" })}
                >
                  <T>Add an API in Settings</T>
                </Button>
              ) : (
                <Select
                  value={draft.generatorId || null}
                  disabled={readOnly}
                  onValueChange={(value) => {
                    if (typeof value === "string") set({ generatorId: value });
                  }}
                >
                  <SelectTrigger size="sm" className="w-full" aria-label={gt`Text generator`}>
                    <SelectValue placeholder={gt`Choose a text generator`}>
                      {(id: string | null) => {
                        const config = generators.find(([key]) => key === id)?.[1];
                        return config ? textGeneratorDisplayName(config, messages) : null;
                      }}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="end" alignItemWithTrigger={false}>
                    {generators.map(([id, config]) => (
                      <SelectItem key={id} value={id}>
                        {textGeneratorDisplayName(config, messages)}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              ),
            )}
            {field(
              gt`Model`,
              <Input
                size="sm"
                aria-label={gt`Model`}
                placeholder={gt`Enter the model name`}
                spellCheck={false}
                disabled={readOnly}
                value={draft.generatorModel}
                onChange={(event) => set({ generatorModel: event.target.value })}
              />,
            )}
          </>
        ) : null}
        {draft.protocol === "off" && saved === null ? null : (
          <SettingsRow
            title={
              test.kind === "testing" ? (
                <span className="text-muted-foreground">
                  <T>Testing connection…</T>
                </span>
              ) : test.kind === "ok" ? (
                <span className="text-success tabular-nums">
                  {gt`Connected · ${{ latency: test.latencyMs }} ms`}
                </span>
              ) : test.kind === "failed" ? (
                <span className="text-destructive">{errorLabel(test.error)}</span>
              ) : dirty ? (
                <span className="text-muted-foreground">
                  <T>Save to test the connection.</T>
                </span>
              ) : (
                <span className="text-muted-foreground">
                  <T>Not tested</T>
                </span>
              )
            }
            control={
              <div className="flex items-center gap-2">
                {dirty ? (
                  <Button size="sm" disabled={!canSave} onClick={save}>
                    <T>Save</T>
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="outline"
                  disabled={dirty || saved === null || test.kind === "testing"}
                  onClick={runTest}
                >
                  <T>Test connection</T>
                </Button>
              </div>
            }
          />
        )}
      </SettingsSection>
      {draft.protocol === "systemone" ? (
        <p className="mt-2 px-3 text-muted-foreground text-xs sm:px-4">
          <T>
            Sign up now for $5 of free credit. Paste the key here and it works right away, making
            memory much more useful.
          </T>{" "}
          <InlineButton onClick={openSignup}>
            <T context="open the SystemOne sign-up page">Sign up</T>
          </InlineButton>
        </p>
      ) : null}
    </>
  );
}
