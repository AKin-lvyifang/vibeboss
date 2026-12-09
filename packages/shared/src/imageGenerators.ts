import {
  type ImageGeneratorConfig,
  type ImageGeneratorConnection,
  type ImageGeneratorId,
  type ImageGeneratorKind,
  type ProviderInstanceId,
  type ServerSettings,
  type SettingsSecretValue,
  type TextGeneratorConfig,
} from "@t3tools/contracts";

type TextSources = Pick<ServerSettings, "textGenerators">;
type ImageSettings = TextSources &
  Pick<ServerSettings, "imageGenerators" | "defaultImageGenerator">;

function isImageGeneratorEndpoint(kind: ImageGeneratorKind, baseUrl: string): boolean {
  if (kind === "openaiCompatible") return true;
  const url = new URL(baseUrl);
  return (
    url.protocol === "https:" &&
    url.port === "" &&
    url.hostname === (kind === "google" ? "generativelanguage.googleapis.com" : "api.openai.com")
  );
}

function isImageGeneratorTextSource(
  kind: ImageGeneratorKind,
  source: TextGeneratorConfig,
): boolean {
  return (
    (kind === "google" ? source.kind === "google" : source.kind === "openaiCompatible") &&
    isImageGeneratorEndpoint(kind, source.baseUrl)
  );
}

export type ImageGeneratorConnectionState =
  | { readonly status: "ready"; readonly baseUrl: string; readonly apiKey: SettingsSecretValue }
  | { readonly status: "source_missing" | "source_disabled" | "incompatible" | "missing_key" };

export function resolveImageGeneratorConnection(
  settings: TextSources,
  connection: ImageGeneratorConnection,
): ImageGeneratorConnectionState {
  let source: { readonly baseUrl: string; readonly apiKey: SettingsSecretValue };
  if (connection.keyFrom !== undefined) {
    const id: ProviderInstanceId = connection.keyFrom;
    const text = Object.hasOwn(settings.textGenerators, id)
      ? settings.textGenerators[id]
      : undefined;
    if (text === undefined) return { status: "source_missing" };
    if (!text.enabled) return { status: "source_disabled" };
    if (!isImageGeneratorTextSource(connection.kind, text)) return { status: "incompatible" };
    source = text;
  } else {
    if (!isImageGeneratorEndpoint(connection.kind, connection.baseUrl)) {
      return { status: "incompatible" };
    }
    source = connection;
  }
  return source.apiKey === ""
    ? { status: "missing_key" }
    : { status: "ready", baseUrl: source.baseUrl, apiKey: source.apiKey };
}

function isImageGeneratorAvailable(settings: TextSources, config: ImageGeneratorConfig): boolean {
  return config.enabled && resolveImageGeneratorConnection(settings, config).status === "ready";
}

export function resolveDefaultImageGenerator(
  settings: ImageSettings,
): { readonly id: ImageGeneratorId; readonly config: ImageGeneratorConfig } | undefined {
  const preferred = settings.defaultImageGenerator;
  if (preferred !== null && Object.hasOwn(settings.imageGenerators, preferred)) {
    const config = settings.imageGenerators[preferred];
    if (config !== undefined && isImageGeneratorAvailable(settings, config)) {
      return { id: preferred, config };
    }
  }

  for (const [id, config] of Object.entries(settings.imageGenerators)) {
    if (isImageGeneratorAvailable(settings, config)) return { id: id as ImageGeneratorId, config };
  }
  return undefined;
}
