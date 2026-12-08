import type { TextGeneratorModel } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { HttpClientRequest } from "effect/http";

import type {
  endpoint,
  readModel,
  sendJson,
  sortModels,
  TextGeneratorDriver,
  TextGeneratorRequestError,
  withTimeout,
} from "../textGeneration/textGeneratorDrivers.ts";

/** The upstream driver file's helpers, passed in so the two files don't import each other. */
export interface GoogleTextGeneratorHelpers {
  readonly endpoint: typeof endpoint;
  readonly sendJson: typeof sendJson;
  readonly withTimeout: typeof withTimeout;
  readonly readModel: typeof readModel;
  readonly sortModels: typeof sortModels;
  readonly requestError: (detail: string) => TextGeneratorRequestError;
  readonly generateTimeout: Parameters<typeof withTimeout>[1];
  readonly listModelsTimeout: Parameters<typeof withTimeout>[1];
  readonly maxModelPages: number;
}

/**
 * Google's Gemini API (generativelanguage host) or Agent Platform (aiplatform host, express or
 * /projects/{project}/locations/{region}). Both take the key in `x-goog-api-key`.
 */
export const isGoogleAgentPlatformUrl = (baseUrl: string) => {
  try {
    return new URL(baseUrl).hostname.endsWith("aiplatform.googleapis.com");
  } catch {
    return false;
  }
};

/**
 * Agent Platform cannot list Google's models with an API key (its model list takes OAuth only),
 * so its picker offers these text models. Update the list when Google ships a new family.
 */
export const GOOGLE_AGENT_PLATFORM_MODELS: ReadonlyArray<TextGeneratorModel> = [
  { id: "gemini-4-carbon", name: "Gemini 4 Carbon" },
  { id: "gemini-4-neon", name: "Gemini 4 Neon" },
  { id: "gemini-4-argon", name: "Gemini 4 Argon" },
  { id: "gemini-3.5-flash", name: "Gemini 3.5 Flash" },
  { id: "gemini-3.5-flash-lite", name: "Gemini 3.5 Flash-Lite" },
  { id: "gemini-3.1-pro-preview", name: "Gemini 3.1 Pro Preview" },
];

const GoogleGenerateResponse = Schema.Struct({
  candidates: Schema.optional(
    Schema.Array(
      Schema.Struct({
        finishReason: Schema.optional(Schema.String),
        content: Schema.optional(
          Schema.Struct({
            parts: Schema.optional(
              Schema.Array(
                Schema.Struct({
                  text: Schema.optional(Schema.String),
                  thought: Schema.optional(Schema.Boolean),
                }),
              ),
            ),
          }),
        ),
      }),
    ),
  ),
  promptFeedback: Schema.optional(Schema.Struct({ blockReason: Schema.optional(Schema.String) })),
});
const GoogleModelPage = Schema.Struct({
  models: Schema.optional(
    Schema.Array(
      Schema.Struct({
        name: Schema.String,
        displayName: Schema.optional(Schema.String),
        supportedGenerationMethods: Schema.optional(Schema.Array(Schema.String)),
      }),
    ),
  ),
  nextPageToken: Schema.optional(Schema.String),
});

const googleRequest = (request: HttpClientRequest.HttpClientRequest, apiKey: string) =>
  apiKey ? HttpClientRequest.setHeader(request, "x-goog-api-key", apiKey) : request;

/** The model's resource path under the base URL, which differs between the two APIs. */
export const googleModelPath = (baseUrl: string, model: string) => {
  const id = encodeURIComponent(model.trim().replace(/^(publishers\/google\/)?models\//, ""));
  return isGoogleAgentPlatformUrl(baseUrl) ? `/publishers/google/models/${id}` : `/models/${id}`;
};

/**
 * Gemini API lists every model that supports generateContent, including ones that answer only
 * with audio or images; a text task can't use those.
 */
export const isGoogleTextModel = (id: string) =>
  !/(^|-)(tts|image|native-audio|embedding|aqa)(-|$)/.test(id) && !id.startsWith("imagen");

export const makeGoogleTextGeneratorDriver = ({
  endpoint,
  sendJson,
  withTimeout,
  readModel,
  sortModels,
  requestError,
  generateTimeout,
  listModelsTimeout,
  maxModelPages,
}: GoogleTextGeneratorHelpers): TextGeneratorDriver => {
  const generateWithGoogle: TextGeneratorDriver["generate"] = (connection, model, prompt) => {
    const { label } = connection;
    const request = googleRequest(
      HttpClientRequest.post(
        endpoint(connection, `${googleModelPath(connection.baseUrl, model)}:generateContent`),
      ).pipe(
        HttpClientRequest.bodyJsonUnsafe({
          contents: [{ role: "user", parts: [{ text: prompt }] }],
        }),
      ),
      connection.apiKey,
    );
    return sendJson(label, request, GoogleGenerateResponse).pipe(
      Effect.flatMap((response) => {
        const candidate = response.candidates?.[0];
        if (candidate?.finishReason === "MAX_TOKENS") {
          return Effect.fail(requestError(`${label} reached its output limit.`));
        }
        const text = (candidate?.content?.parts ?? [])
          .flatMap((part) => (part.text && part.thought !== true ? [part.text] : []))
          .join("")
          .trim();
        if (text) return Effect.succeed(text);
        const blocked = response.promptFeedback?.blockReason ?? candidate?.finishReason;
        return Effect.fail(
          requestError(
            blocked ? `${label} returned no text (${blocked}).` : `${label} returned no text.`,
          ),
        );
      }),
      withTimeout(label, generateTimeout),
    );
  };

  return {
    kind: "google",
    generate: generateWithGoogle,
    listModels: Effect.fn("TextGenerator.google.listModels")(
      function* (connection) {
        if (isGoogleAgentPlatformUrl(connection.baseUrl)) {
          // Nothing to list with a key, so Connect proves the key, project and region with one
          // tiny prompt instead; the result is cached like any model list.
          yield* generateWithGoogle(
            connection,
            GOOGLE_AGENT_PLATFORM_MODELS[0]!.id,
            "Reply with OK.",
          );
          return GOOGLE_AGENT_PLATFORM_MODELS;
        }
        const { label } = connection;
        const models = new Map<string, TextGeneratorModel>();
        let pageToken: string | undefined;
        for (let page = 0; page < maxModelPages; page++) {
          let request = HttpClientRequest.get(endpoint(connection, "/models")).pipe(
            HttpClientRequest.setUrlParam("pageSize", "1000"),
          );
          if (pageToken) request = HttpClientRequest.setUrlParam(request, "pageToken", pageToken);
          const result = yield* sendJson(
            label,
            googleRequest(request, connection.apiKey),
            GoogleModelPage,
          );
          for (const entry of result.models ?? []) {
            // Embedding, TTS and other models cannot answer a text prompt.
            if (!entry.supportedGenerationMethods?.includes("generateContent")) continue;
            const id = entry.name.replace(/^models\//, "");
            if (!isGoogleTextModel(id)) continue;
            const model = readModel({
              id,
              name: entry.displayName,
            });
            if (model) models.set(model.id, model);
          }
          if (!result.nextPageToken || result.nextPageToken === pageToken) break;
          pageToken = result.nextPageToken;
        }
        return sortModels(models.values());
      },
      (effect, connection) => effect.pipe(withTimeout(connection.label, listModelsTimeout)),
    ),
  };
};
