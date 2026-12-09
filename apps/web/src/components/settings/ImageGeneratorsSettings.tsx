import {
  type EnvironmentId,
  ImageGeneratorConfig,
  type ImageGeneratorConnection,
  type ImageGeneratorId,
  type ImageGeneratorKind,
  isSecretReference,
  ProviderDriverKind,
  type ProviderInstanceId,
  type SecretReference,
  type ServerSettings,
  type TestImageGeneratorResult,
} from "@t3tools/contracts";
import {
  resolveDefaultImageGenerator,
  resolveImageGeneratorConnection,
} from "@t3tools/shared/imageGenerators";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import {
  CircleCheckIcon,
  ImageIcon,
  MoreVertical,
  PlusIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useId, useState } from "react";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { textGeneratorDisplayName } from "../../textGenerators";
import { GOOGLE_GEMINI_API_URL } from "../../vibebossGoogleTextGenerator";
import {
  formatElapsed,
  imageGeneratorDisplayName,
  nextImageGeneratorId,
  testImageGenerator,
  useImageGeneratorModels,
} from "../../vibebossImageGenerators";
import { GeneratedImageButton } from "../chat/VibeBossImageGeneration";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { WizardFooter, WizardHeader, WizardPanel, WizardPopup, WizardSteps } from "../ui/wizard";
import { SecretSourceInput, useSecretSources } from "./SecretSourceInput";
import { useSearchableSetting } from "./settingsSearch";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const decodeImageGenerator = Schema.decodeUnknownOption(ImageGeneratorConfig);

type Saved = { readonly id: ImageGeneratorId; readonly config: ImageGeneratorConfig };
type Editing = Saved | "new";
type TestState =
  | { readonly status: "running" }
  | { readonly status: "ok"; readonly result: TestImageGeneratorResult }
  | { readonly status: "error"; readonly message: string };

const KINDS: ReadonlyArray<{
  readonly kind: ImageGeneratorKind;
  readonly label: string;
  readonly hint: string;
  readonly baseUrl: string;
}> = [
  {
    kind: "google",
    label: "Google",
    hint: msg("Nano Banana models"),
    baseUrl: GOOGLE_GEMINI_API_URL,
  },
  {
    kind: "openai",
    label: "OpenAI",
    hint: msg("GPT Image models"),
    baseUrl: "https://api.openai.com/v1",
  },
  {
    kind: "openaiCompatible",
    label: msg("Custom"),
    hint: msg("OpenAI-compatible API"),
    baseUrl: "",
  },
];

function kindIcon(kind: ImageGeneratorKind) {
  return ProviderDriverKind.make(kind);
}

/** Text generators whose saved key and endpoint can also make images of this kind. */
function keySources(
  settings: Pick<ServerSettings, "textGenerators">,
  kind: ImageGeneratorKind,
): ReadonlyArray<ProviderInstanceId> {
  return (Object.keys(settings.textGenerators) as ProviderInstanceId[]).filter(
    (id) => resolveImageGeneratorConnection(settings, { kind, keyFrom: id }).status === "ready",
  );
}

/** Rows that list, add, test, edit, and remove one environment's image generators. */
export function ImageGeneratorsSettings({
  environmentId,
  environmentLabel,
  readOnly,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly readOnly: boolean;
}) {
  const setting = useSearchableSetting();
  const gt = useGT();
  const messages = useMessages();
  const settings = useEnvironmentSettings(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [removing, setRemoving] = useState<ImageGeneratorId | null>(null);
  const [tests, setTests] = useState<Readonly<Record<string, TestState>>>({});
  const generators = Object.entries(settings.imageGenerators) as Array<
    [ImageGeneratorId, ImageGeneratorConfig]
  >;
  const defaultId = resolveDefaultImageGenerator(settings)?.id ?? null;
  const removingConfig = removing === null ? undefined : settings.imageGenerators[removing];
  const textName = (id: ProviderInstanceId) => {
    const text = settings.textGenerators[id];
    return text ? textGeneratorDisplayName(text, messages) : id;
  };

  const runTest = async (id: ImageGeneratorId) => {
    setTests((current) => ({ ...current, [id]: { status: "running" } }));
    const result = await testImageGenerator(environmentId, id);
    setTests((current) => ({
      ...current,
      [id]:
        "error" in result ? { status: "error", message: result.error } : { status: "ok", result },
    }));
  };
  const clearTest = (id: ImageGeneratorId) =>
    setTests((current) =>
      Object.fromEntries(Object.entries(current).filter(([key]) => key !== id)),
    );

  return (
    <>
      <SettingsSection
        {...setting("image-generators")}
        headerAction={
          !readOnly ? (
            <Button size="xs" variant="outline" onClick={() => setEditing("new")}>
              <PlusIcon className="size-3" aria-hidden />
              <T>Add generator</T>
            </Button>
          ) : null
        }
      >
        {generators.length === 0 ? (
          <SettingsRow
            title={gt`No image generators yet`}
            description={gt`Add one and every agent can generate images.`}
          />
        ) : null}
        {generators.map(([id, config]) => {
          const name = imageGeneratorDisplayName(config);
          const test = tests[id];
          const connection = resolveImageGeneratorConnection(settings, config);
          const source =
            config.keyFrom !== undefined
              ? gt`Uses ${{ name: textName(config.keyFrom) }}'s key`
              : gt`Own key`;
          const warning =
            connection.status === "source_disabled" && config.keyFrom !== undefined
              ? gt`${{ name: textName(config.keyFrom) }} is off, so image generation is unavailable`
              : connection.status === "source_missing"
                ? gt`The text generator whose key it used was removed. Edit it to choose a key.`
                : connection.status === "ready"
                  ? null
                  : gt`The connection is incomplete. Edit it to fix it.`;
          return (
            <SettingsRow
              key={id}
              title={
                <span className="inline-flex items-center gap-2.5">
                  <ProviderInstanceIcon
                    driverKind={kindIcon(config.kind)}
                    displayName={name}
                    badgeContent="none"
                  />
                  {name}
                  {id === defaultId ? (
                    <Badge variant="info" size="sm">
                      <T context="the image generator agents use">Default</T>
                    </Badge>
                  ) : null}
                </span>
              }
              description={
                // Indented past the icon so it lines up with the name.
                <span className="block ps-7.5">
                  {test?.status === "running" ? (
                    <span role="status" className="inline-flex items-center gap-1.5">
                      <Spinner tone="muted" />
                      <T>Generating a test image…</T>
                    </span>
                  ) : test?.status === "ok" ? (
                    <span role="status" className="inline-flex items-center gap-1.5">
                      <CircleCheckIcon className="size-3.5 text-success" aria-hidden />
                      {gt`${{ model: test.result.model }} works · ${{ seconds: formatElapsed(test.result.elapsedMs) }} s`}
                    </span>
                  ) : test?.status === "error" ? (
                    <span role="alert" className="text-destructive">
                      {test.message}
                    </span>
                  ) : warning !== null && config.enabled ? (
                    <span className="inline-flex items-center gap-1.5 text-warning-foreground">
                      <TriangleAlertIcon className="size-3.5 shrink-0" aria-hidden />
                      {warning}
                    </span>
                  ) : (
                    <span className="block truncate">
                      {config.enabled ? "" : gt`Off · `}
                      {config.model} · {source}
                    </span>
                  )}
                </span>
              }
              control={
                readOnly ? null : (
                  <div className="flex items-center gap-2">
                    {test?.status === "ok" ? (
                      <GeneratedImageButton
                        environmentId={environmentId}
                        image={test.result}
                        className="h-9 w-16 rounded-md border object-cover"
                      />
                    ) : null}
                    <Menu>
                      <MenuTrigger
                        render={
                          <Button
                            size="icon-sm"
                            variant="ghost-muted"
                            aria-label={gt`More actions for ${{ name }}`}
                          />
                        }
                      >
                        <MoreVertical />
                      </MenuTrigger>
                      <MenuPopup align="end">
                        <MenuItem
                          disabled={test?.status === "running"}
                          onClick={() => void runTest(id)}
                        >
                          <T>Try one</T>
                        </MenuItem>
                        {id !== defaultId ? (
                          <MenuItem
                            disabled={!config.enabled}
                            onClick={() => updateSettings({ defaultImageGenerator: id })}
                          >
                            <T>Set as default</T>
                          </MenuItem>
                        ) : null}
                        <MenuItem onClick={() => setEditing({ id, config })}>
                          <T>Edit</T>
                        </MenuItem>
                        <MenuSeparator />
                        <MenuItem variant="destructive" onClick={() => setRemoving(id)}>
                          <T>Remove</T>
                        </MenuItem>
                      </MenuPopup>
                    </Menu>
                    <Switch
                      checked={config.enabled}
                      onCheckedChange={(enabled) =>
                        updateSettings({ imageGenerators: { [id]: { ...config, enabled } } })
                      }
                      aria-label={gt`Enable ${{ name }}`}
                    />
                  </div>
                )
              }
            />
          );
        })}
      </SettingsSection>
      {editing !== null ? (
        <ImageGeneratorWizard
          environmentId={environmentId}
          editing={editing}
          onClose={() => setEditing(null)}
          onSave={(id, config) => {
            clearTest(id);
            updateSettings({ imageGenerators: { [id]: config } });
            setEditing(null);
          }}
        />
      ) : null}
      <AlertDialog
        open={removingConfig !== undefined}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>
                Remove <Var>{removingConfig ? imageGeneratorDisplayName(removingConfig) : ""}</Var>?
              </T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                Agents stop using it. If it stored its own API key on <Var>{environmentLabel}</Var>,
                that key is deleted too. Images it already made stay in their threads.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                if (removing !== null) {
                  clearTest(removing);
                  updateSettings({ imageGenerators: { [removing]: null } });
                }
                setRemoving(null);
              }}
            >
              <T>Remove</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

const STEPS = [msg({ context: "wizard step" })`Service`, msg("Connection and model")] as const;
const NEW_KEY = "new";

/**
 * Service picks the API; the second step picks whose key it uses, the model, and its name, and
 * can try one image before saving. Reusing a text generator's key stores only a reference to it.
 */
function ImageGeneratorWizard({
  environmentId,
  editing,
  onClose,
  onSave,
}: {
  readonly environmentId: EnvironmentId;
  readonly editing: Editing;
  readonly onClose: () => void;
  readonly onSave: (id: ImageGeneratorId, config: ImageGeneratorConfig) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const formId = useId();
  const settings = useEnvironmentSettings(environmentId);
  const secretSources = useSecretSources(environmentId);
  const existing = editing === "new" ? null : editing.config;
  const [step, setStep] = useState(existing === null ? 0 : 1);
  const [kind, setKind] = useState<ImageGeneratorKind>(existing?.kind ?? "google");
  const [keySource, setKeySource] = useState<string>(
    existing === null ? NEW_KEY : (existing.keyFrom ?? NEW_KEY),
  );
  const [baseUrl, setBaseUrl] = useState(
    existing?.baseUrl ?? KINDS.find((entry) => entry.kind === kind)!.baseUrl,
  );
  const [keyDraft, setKeyDraft] = useState<string | SecretReference>(
    isSecretReference(existing?.apiKey) ? existing.apiKey : "",
  );
  const [keyValid, setKeyValid] = useState(true);
  const [model, setModel] = useState(existing?.model ?? "");
  const [label, setLabel] = useState(existing?.label ?? "");
  const [test, setTest] = useState<TestState | null>(null);
  // Fixed for the wizard's life, so tests and the save name the same generator.
  const [id] = useState<ImageGeneratorId | null>(editing === "new" ? null : editing.id);
  const draftId = (forKind: ImageGeneratorKind) => id ?? nextImageGeneratorId(forKind, settings);

  const sources = keySources(settings, kind);
  // A saved literal key arrives redacted; sending the marker back keeps it.
  const storedKey =
    existing?.kind === kind && typeof existing.apiKey === "string" ? existing.apiKey : "";
  type ConnectionEdit = {
    readonly kind?: ImageGeneratorKind;
    readonly keySource?: string;
    readonly key?: string | SecretReference;
  };
  const connectionFor = (next: ConnectionEdit = {}): ImageGeneratorConnection | null => {
    const forKind = next.kind ?? kind;
    const forSource = next.keySource ?? keySource;
    if (forSource !== NEW_KEY) return { kind: forKind, keyFrom: forSource as ProviderInstanceId };
    const forKey = next.key ?? keyDraft;
    const apiKey = typeof forKey === "string" ? forKey.trim() || storedKey : forKey;
    const url =
      forKind === "openaiCompatible"
        ? baseUrl.trim()
        : KINDS.find((entry) => entry.kind === forKind)!.baseUrl;
    if (url === "" || apiKey === "") return null;
    return { kind: forKind, baseUrl: url, apiKey };
  };
  const connection = connectionFor();
  // The model list follows the connection as of the last finished edit, not every keystroke.
  const [committed, setCommitted] = useState<ImageGeneratorConnection | null>(() =>
    existing === null
      ? null
      : existing.keyFrom !== undefined
        ? { kind: existing.kind, keyFrom: existing.keyFrom }
        : { kind: existing.kind, baseUrl: existing.baseUrl, apiKey: existing.apiKey },
  );
  const commit = (next: ConnectionEdit = {}) => setCommitted(connectionFor(next));
  const modelsResult = useImageGeneratorModels(environmentId, draftId(kind), committed);
  const modelOptions = AsyncResult.isSuccess(modelsResult) ? modelsResult.value : [];
  const modelsError = Option.getOrUndefined(AsyncResult.error(modelsResult));
  const modelsLoading = committed !== null && AsyncResult.isWaiting(modelsResult);
  // A built-in service lists exactly what it serves, so it starts on its first model.
  const effectiveModel =
    model.trim() === "" && kind !== "openaiCompatible" ? (modelOptions[0]?.id ?? "") : model;
  // An unnamed generator keeps the service's model name, so rows read "Nano Banana", not an id.
  const modelLabel = modelOptions.find((entry) => entry.id === effectiveModel.trim())?.name;
  const config =
    connection === null
      ? Option.none()
      : decodeImageGenerator({
          ...connection,
          model: effectiveModel.trim(),
          ...(label.trim()
            ? { label: label.trim() }
            : modelLabel !== undefined && modelLabel !== effectiveModel.trim()
              ? { label: modelLabel }
              : {}),
          enabled: existing?.enabled ?? true,
        });
  const canSave = keyValid && Option.isSome(config);

  const goToConnection = () => {
    const first = keySources(settings, kind)[0];
    const nextSource = first ?? NEW_KEY;
    setKeySource(nextSource);
    setBaseUrl(KINDS.find((entry) => entry.kind === kind)!.baseUrl);
    setModel("");
    setTest(null);
    setStep(1);
    commit({ keySource: nextSource });
    // Next unmounts with step one; without this, focus lands on the step list.
    requestAnimationFrame(() =>
      document.getElementById(formId)?.querySelector<HTMLElement>("[role=radio], input")?.focus(),
    );
  };

  const runTest = async () => {
    if (!Option.isSome(config)) return;
    setTest({ status: "running" });
    const result = await testImageGenerator(environmentId, draftId(kind), config.value);
    setTest(
      "error" in result ? { status: "error", message: result.error } : { status: "ok", result },
    );
  };

  const save = () => {
    if (!canSave || !Option.isSome(config)) return;
    onSave(draftId(kind), config.value);
  };

  const modelName =
    modelOptions.find((entry) => entry.id === effectiveModel)?.name ?? effectiveModel;
  const listId = `${formId}-models`;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <WizardPopup>
        <WizardHeader
          title={
            existing
              ? gt`Edit ${{ name: imageGeneratorDisplayName(existing) }}`
              : gt`Add an image generator`
          }
          description={gt`Agents call it to generate images. Your API key is stored on this environment.`}
        >
          {existing === null ? (
            <WizardSteps
              steps={STEPS.map((entry) => messages(entry))}
              currentStep={step}
              isStepDisabled={(index) => index > step}
              onStepChange={setStep}
            />
          ) : null}
        </WizardHeader>
        <WizardPanel>
          {step === 0 ? (
            <RadioGroup
              aria-label={gt`Service`}
              value={kind}
              onValueChange={(value) => setKind(value as ImageGeneratorKind)}
              className="grid grid-cols-1 sm:grid-cols-3"
            >
              {KINDS.map((entry) => (
                <label
                  key={entry.kind}
                  className={
                    entry.kind === kind
                      ? "flex cursor-pointer flex-col items-start gap-2 rounded-lg border border-primary bg-primary/5 p-3 text-sm ring-1 ring-primary ring-inset"
                      : "flex cursor-pointer flex-col items-start gap-2 rounded-lg border bg-background p-3 text-sm hover:bg-accent/50"
                  }
                >
                  <span className="flex w-full items-center gap-2">
                    <ProviderInstanceIcon
                      driverKind={kindIcon(entry.kind)}
                      displayName={messages(entry.label)}
                      badgeContent="none"
                    />
                    <span className="flex-1 font-medium">{messages(entry.label)}</span>
                    <Radio value={entry.kind} />
                  </span>
                  <span className="text-xs text-muted-foreground">{messages(entry.hint)}</span>
                </label>
              ))}
            </RadioGroup>
          ) : (
            <form
              id={formId}
              className="grid gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                save();
              }}
            >
              {kind === "openaiCompatible" && keySource === NEW_KEY ? (
                <div className="grid gap-1.5">
                  <Label htmlFor={`${formId}-url`}>
                    <T>Base URL</T>
                  </Label>
                  <Input
                    id={`${formId}-url`}
                    placeholder="https://"
                    value={baseUrl}
                    spellCheck={false}
                    onChange={(event) => {
                      setBaseUrl(event.target.value);
                      setTest(null);
                    }}
                    onBlur={() => commit()}
                  />
                </div>
              ) : null}
              <div className="grid gap-1.5">
                <Label htmlFor={sources.length > 0 ? undefined : `${formId}-key`}>
                  <T>API key</T>
                </Label>
                {sources.length > 0 || keySource !== NEW_KEY ? (
                  <RadioGroup
                    aria-label={gt`API key`}
                    value={keySource}
                    onValueChange={(value) => {
                      const next = String(value);
                      setKeySource(next);
                      setTest(null);
                      commit({ keySource: next });
                    }}
                  >
                    {[
                      ...sources,
                      ...(keySource !== NEW_KEY &&
                      !sources.includes(keySource as ProviderInstanceId)
                        ? [keySource as ProviderInstanceId]
                        : []),
                    ].map((source) => {
                      const text = settings.textGenerators[source];
                      return (
                        <label
                          key={source}
                          className="flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2 text-sm"
                        >
                          <Radio value={source} className="mt-0.5" />
                          <span className="grid min-w-0">
                            <span>
                              {gt`Use the key from text generator “${{ name: text ? textGeneratorDisplayName(text, messages) : source }}”`}
                            </span>
                            {text ? (
                              <span className="truncate text-xs text-muted-foreground">
                                {text.baseUrl.replace(/^https?:\/\//, "")}
                              </span>
                            ) : null}
                          </span>
                        </label>
                      );
                    })}
                    <label className="flex cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2 text-sm">
                      <Radio value={NEW_KEY} />
                      <T>Enter a new key</T>
                    </label>
                  </RadioGroup>
                ) : null}
                {keySource === NEW_KEY ? (
                  <SecretSourceInput
                    id={`${formId}-key`}
                    aria-label={gt`API key`}
                    value={keyDraft}
                    configured={storedKey !== ""}
                    sources={secretSources}
                    onChange={(event) => {
                      setKeyDraft(event.target.value);
                      setTest(null);
                    }}
                    onBlur={() => commit()}
                    onSecretChange={(secret) => {
                      // SecretSourceInput does not call onBlur for references, so commit here.
                      setKeyDraft(secret ?? "");
                      setTest(null);
                      commit({ key: secret ?? "" });
                    }}
                    onValidityChange={setKeyValid}
                    autoFocus={existing === null}
                  />
                ) : null}
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor={`${formId}-model`}>
                  <T>Model</T>
                </Label>
                {kind !== "openaiCompatible" && modelOptions.length > 0 ? (
                  <Select
                    value={effectiveModel}
                    onValueChange={(value) => {
                      if (value === null) return;
                      setModel(value);
                      setTest(null);
                    }}
                  >
                    <SelectTrigger id={`${formId}-model`} aria-label={gt`Model`}>
                      <SelectValue>{modelName}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {modelOptions.map((entry) => (
                        <SelectItem key={entry.id} value={entry.id}>
                          <span className="grid min-w-0">
                            <span className="truncate">{entry.name}</span>
                            {entry.name !== entry.id ? (
                              <span className="truncate font-mono text-xs text-muted-foreground">
                                {entry.id}
                              </span>
                            ) : null}
                          </span>
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                ) : (
                  <>
                    <Input
                      id={`${formId}-model`}
                      placeholder={gt`Model ID`}
                      value={model}
                      spellCheck={false}
                      list={modelOptions.length > 0 ? listId : undefined}
                      onChange={(event) => {
                        setModel(event.target.value);
                        setTest(null);
                      }}
                    />
                    {modelOptions.length > 0 ? (
                      <datalist id={listId}>
                        {modelOptions.map((entry) => (
                          <option key={entry.id} value={entry.id}>
                            {entry.name}
                          </option>
                        ))}
                      </datalist>
                    ) : null}
                  </>
                )}
                {modelsLoading ? (
                  <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Spinner tone="muted" />
                    <T>Loading models…</T>
                  </span>
                ) : modelsError !== undefined ? (
                  <span role="alert" className="text-xs text-destructive">
                    {modelsError}
                  </span>
                ) : null}
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor={`${formId}-label`}>
                  <T>Name (optional)</T>
                </Label>
                <Input
                  id={`${formId}-label`}
                  placeholder={modelName || gt`e.g. Nano Banana`}
                  value={label}
                  onChange={(event) => setLabel(event.target.value)}
                />
              </div>
              <div className="flex items-center gap-3 text-sm">
                {test?.status === "running" ? (
                  <span
                    role="status"
                    className="inline-flex items-center gap-1.5 text-muted-foreground"
                  >
                    <Spinner tone="muted" />
                    <T>Generating a test image…</T>
                  </span>
                ) : test?.status === "ok" ? (
                  <>
                    <GeneratedImageButton
                      environmentId={environmentId}
                      image={test.result}
                      className="h-12 w-20 rounded-md border object-cover"
                    />
                    <span role="status" className="inline-flex items-center gap-1.5">
                      <CircleCheckIcon className="size-3.5 text-success" aria-hidden />
                      {gt`Works · ${{ seconds: formatElapsed(test.result.elapsedMs) }} s`}
                    </span>
                  </>
                ) : test?.status === "error" ? (
                  <span role="alert" className="text-destructive">
                    {test.message}
                  </span>
                ) : (
                  <span className="text-muted-foreground">
                    <T>Billed at the model's normal rate</T>
                  </span>
                )}
                <span className="flex-1" />
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={!canSave || test?.status === "running"}
                  onClick={() => void runTest()}
                >
                  <ImageIcon />
                  <T>Try one</T>
                </Button>
              </div>
            </form>
          )}
        </WizardPanel>
        <WizardFooter
          leading={
            step > 0 && existing === null ? (
              <Button variant="ghost" onClick={() => setStep(0)}>
                <T>Back</T>
              </Button>
            ) : null
          }
        >
          <Button variant="outline" onClick={onClose}>
            <T>Cancel</T>
          </Button>
          {step === 0 ? (
            <Button onClick={goToConnection}>
              <T>Next</T>
            </Button>
          ) : (
            <Button type="submit" form={formId} disabled={!canSave}>
              <T>Save</T>
            </Button>
          )}
        </WizardFooter>
      </WizardPopup>
    </Dialog>
  );
}
