// @effect-diagnostics nodeBuiltinImport:off
import * as NodeBuffer from "node:buffer";
import {
  ImageGenerationError,
  type ImageGenerationAspectRatio,
  type ImageGeneratorKind,
  type ListImageGeneratorModelsResult,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
} from "@t3tools/contracts";
import { imageMimeTypeFromBytes } from "@t3tools/shared/image";
import { readImageDimensions } from "@t3tools/shared/imageDimensions";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

const MAX_IMAGE_BYTES = PROVIDER_SEND_TURN_MAX_IMAGE_BYTES;
const MAX_IMAGE_RESPONSE_BYTES = Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 256 * 1024;
const MAX_MODEL_LIST_BYTES = 2 * 1024 * 1024;
const MAX_ERROR_BYTES = 64 * 1024;

type Connection = {
  readonly kind: ImageGeneratorKind;
  readonly baseUrl: string;
  readonly apiKey: string;
};

export interface GeneratedImage {
  readonly bytes: Uint8Array;
  readonly mimeType: "image/jpeg" | "image/png" | "image/webp" | "image/gif";
  readonly width: number;
  readonly height: number;
}

const failure = (code: ImageGenerationError["code"]) => new ImageGenerationError({ code });

const ProviderError = Schema.Struct({
  error: Schema.optionalKey(
    Schema.Struct({
      code: Schema.optionalKey(Schema.Unknown),
      status: Schema.optionalKey(Schema.String),
      message: Schema.optionalKey(Schema.String),
    }),
  ),
});

const GeminiResult = Schema.Struct({
  promptFeedback: Schema.optionalKey(
    Schema.Struct({ blockReason: Schema.optionalKey(Schema.String) }),
  ),
  candidates: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        finishReason: Schema.optionalKey(Schema.String),
        content: Schema.optionalKey(
          Schema.Struct({
            parts: Schema.optionalKey(
              Schema.Array(
                Schema.Struct({
                  inlineData: Schema.optionalKey(Schema.Struct({ data: Schema.String })),
                }),
              ),
            ),
          }),
        ),
      }),
    ),
  ),
});

const ImagesResult = Schema.Struct({
  data: Schema.optionalKey(
    Schema.Array(Schema.Struct({ b64_json: Schema.optionalKey(Schema.String) })),
  ),
});

const GeminiModelPage = Schema.Struct({
  models: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        name: Schema.String,
        displayName: Schema.optionalKey(Schema.String),
        supportedGenerationMethods: Schema.optionalKey(Schema.Array(Schema.String)),
      }),
    ),
  ),
  nextPageToken: Schema.optionalKey(Schema.String),
});

const CompatibleModelList = Schema.Struct({
  data: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.optionalKey(Schema.String) })),
});

const OpenAiModelList = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({ id: Schema.String, created: Schema.optionalKey(Schema.Number) }),
  ),
});

const decodeOpenAiList = Schema.decodeUnknownEffect(OpenAiModelList);
const decodeProviderError = Schema.decodeUnknownOption(ProviderError);
const decodeGeminiResult = Schema.decodeUnknownOption(GeminiResult);
const decodeImagesResult = Schema.decodeUnknownOption(ImagesResult);
const decodeGeminiPage = Schema.decodeUnknownEffect(GeminiModelPage);
const decodeCompatibleList = Schema.decodeUnknownEffect(CompatibleModelList);

function endpoint(connection: Connection, path: string) {
  const url = new URL(connection.baseUrl);
  url.search = "";
  url.hash = "";
  url.pathname = `${url.pathname.replace(/\/+$/, "") || (connection.kind === "google" ? "/v1beta" : connection.kind === "openai" ? "/v1" : "")}${path}`;
  return url;
}

function authorize(connection: Connection, request: HttpClientRequest.HttpClientRequest) {
  return connection.kind === "google"
    ? HttpClientRequest.setHeader(request, "x-goog-api-key", connection.apiKey)
    : HttpClientRequest.bearerToken(request, connection.apiKey);
}

function classifyProviderError(status: number, body: unknown): ImageGenerationError {
  const detail = Option.getOrUndefined(decodeProviderError(body))?.error;
  const message = detail?.message ?? "";
  if (
    status === 402 ||
    detail?.code === "insufficient_quota" ||
    /prepayment credits are depleted|billing hard limit/i.test(message)
  )
    return failure("insufficient_balance");
  // Gemini answers a bad key with 400 INVALID_ARGUMENT, not 401.
  if (
    status === 401 ||
    status === 403 ||
    (status === 400 && /API key not valid|API_KEY_INVALID|API key expired/i.test(message))
  )
    return failure("credential_rejected");
  if (status === 429) return failure("rate_limited");
  if (status === 408 || status === 504) return failure("timed_out");
  if (
    detail?.code === "content_policy_violation" ||
    detail?.code === "moderation_blocked" ||
    detail?.code === "safety_violations"
  )
    return failure("content_blocked");
  if (status === 404) return failure("connection_unavailable");
  return failure("upstream_unavailable");
}

const requestJson = Effect.fn("ImageGeneratorProviders.requestJson")(function* (
  request: HttpClientRequest.HttpClientRequest,
  limit: number,
) {
  const http = yield* HttpClient.HttpClient;
  // Keep secrets and request/response bodies outside HTTP traces and decline credential redirects.
  const response = yield* http.execute(request).pipe(
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
    Effect.provideService(HttpClient.TracerPropagationEnabled, false),
    Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
    Effect.mapError(() => failure("upstream_unavailable")),
  );
  const ok = response.status >= 200 && response.status < 300;
  const body = yield* response.stream.pipe(
    Stream.runFoldEffect(
      () => ({ chunks: new Array<Uint8Array>(), length: 0 }),
      (result, chunk) => {
        result.length += chunk.byteLength;
        if (result.length > (ok ? limit : MAX_ERROR_BYTES)) {
          return Effect.fail(failure("upstream_unavailable"));
        }
        result.chunks.push(chunk);
        return Effect.succeed(result);
      },
    ),
    Effect.map(({ chunks, length }): unknown => {
      try {
        return JSON.parse(NodeBuffer.Buffer.concat(chunks, length).toString("utf8"));
      } catch {
        return undefined;
      }
    }),
    Effect.mapError(() => failure("upstream_unavailable")),
    Effect.result,
  );
  if (!ok)
    return yield* classifyProviderError(
      response.status,
      body._tag === "Success" ? body.success : undefined,
    );
  if (body._tag === "Failure") return yield* body.failure;
  return body.success;
});

const openAiSizes = {
  "1:1": "1024x1024",
  "3:2": "1536x1024",
  "2:3": "1024x1536",
  "16:9": "1536x864",
  "9:16": "864x1536",
} satisfies Record<ImageGenerationAspectRatio, string>;

function readImage(base64: string | undefined): GeneratedImage | undefined {
  if (!base64 || base64.length > MAX_IMAGE_RESPONSE_BYTES) return undefined;
  const bytes = NodeBuffer.Buffer.from(base64, "base64");
  if (bytes.byteLength > MAX_IMAGE_BYTES) return undefined;
  const mimeType = imageMimeTypeFromBytes(bytes);
  if (
    mimeType !== "image/jpeg" &&
    mimeType !== "image/png" &&
    mimeType !== "image/webp" &&
    mimeType !== "image/gif"
  )
    return undefined;
  const dimensions = readImageDimensions(bytes);
  return dimensions ? { bytes, mimeType, ...dimensions } : undefined;
}

const blockedGeminiReasons = new Set([
  "SAFETY",
  "BLOCKLIST",
  "PROHIBITED_CONTENT",
  "SPII",
  "IMAGE_SAFETY",
  "IMAGE_PROHIBITED_CONTENT",
]);

export const generateProviderImage = Effect.fn("ImageGeneratorProviders.generate")(function* (
  connection: Connection,
  input: {
    readonly model: string;
    readonly prompt: string;
    readonly aspectRatio?: ImageGenerationAspectRatio;
  },
) {
  const { model, prompt, aspectRatio } = input;
  if (connection.kind === "google") {
    const modelId = encodeURIComponent(model.replace(/^models\//, ""));
    const request = authorize(
      connection,
      HttpClientRequest.post(endpoint(connection, `/models/${modelId}:generateContent`)),
    ).pipe(
      HttpClientRequest.bodyJsonUnsafe({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: {
          responseModalities: ["IMAGE"],
          ...(aspectRatio === undefined ? {} : { imageConfig: { aspectRatio } }),
        },
      }),
    );
    const body = yield* requestJson(request, MAX_IMAGE_RESPONSE_BYTES);
    const decoded = Option.getOrUndefined(decodeGeminiResult(body));
    if (
      decoded?.promptFeedback?.blockReason &&
      decoded.promptFeedback.blockReason !== "BLOCK_REASON_UNSPECIFIED"
    ) {
      return yield* failure("content_blocked");
    }
    let blocked = false;
    for (const candidate of decoded?.candidates ?? []) {
      if (blockedGeminiReasons.has(candidate.finishReason ?? "")) {
        blocked = true;
        continue;
      }
      for (const part of candidate.content?.parts ?? []) {
        const image = readImage(part.inlineData?.data);
        if (image) return image;
      }
    }
    return yield* failure(blocked ? "content_blocked" : "no_image");
  }

  if (
    (aspectRatio === "16:9" || aspectRatio === "9:16") &&
    (connection.kind !== "openai" || !/^gpt-image-2(?:[.-]|$)/.test(model))
  ) {
    return yield* failure("unsupported_aspect_ratio");
  }
  const request = authorize(
    connection,
    HttpClientRequest.post(endpoint(connection, "/images/generations")),
  ).pipe(
    HttpClientRequest.bodyJsonUnsafe({
      model,
      prompt,
      n: 1,
      ...(aspectRatio === undefined ? {} : { size: openAiSizes[aspectRatio] }),
    }),
  );
  const body = yield* requestJson(request, MAX_IMAGE_RESPONSE_BYTES);
  const decoded = Option.getOrUndefined(decodeImagesResult(body));
  for (const part of decoded?.data ?? []) {
    const image = readImage(part.b64_json);
    if (image) return image;
  }
  return yield* failure("no_image");
});

const openAiImageModelName = (id: string) =>
  id
    .split("-")
    .map((part) =>
      part === "gpt"
        ? "GPT"
        : part === "chatgpt"
          ? "ChatGPT"
          : part.charAt(0).toUpperCase() + part.slice(1),
    )
    .join(" ");

export const listProviderImageModels = Effect.fn("ImageGeneratorProviders.listModels")(function* (
  connection: Connection,
): Effect.fn.Return<ListImageGeneratorModelsResult, ImageGenerationError, HttpClient.HttpClient> {
  const url = endpoint(connection, "/models");
  if (connection.kind === "openai") {
    const body = yield* requestJson(
      authorize(connection, HttpClientRequest.get(url)),
      MAX_MODEL_LIST_BYTES,
    );
    const list = yield* decodeOpenAiList(body).pipe(
      Effect.mapError(() => failure("upstream_unavailable")),
    );
    return {
      // Dated snapshots duplicate their alias; newest models first.
      models: list.data
        .filter(({ id }) => /^(?:chat)?gpt-image-/.test(id) && !/-\d{4}-\d{2}-\d{2}$/.test(id))
        .toSorted((a, b) => (b.created ?? 0) - (a.created ?? 0) || b.id.localeCompare(a.id))
        .map(({ id }) => ({ id, name: openAiImageModelName(id) })),
    };
  }
  if (connection.kind === "openaiCompatible") {
    const body = yield* requestJson(
      authorize(connection, HttpClientRequest.get(url)),
      MAX_MODEL_LIST_BYTES,
    );
    const list = yield* decodeCompatibleList(body).pipe(
      Effect.mapError(() => failure("upstream_unavailable")),
    );
    return {
      models: list.data.flatMap(({ id, name }) =>
        id.trim() ? [{ id: id.trim(), name: name?.trim() || id.trim() }] : [],
      ),
    };
  }

  const models = new Map<string, { readonly id: string; readonly name: string }>();
  for (let page = 0; page < 10; page++) {
    const body = yield* requestJson(
      authorize(connection, HttpClientRequest.get(url)),
      MAX_MODEL_LIST_BYTES,
    );
    const list = yield* decodeGeminiPage(body).pipe(
      Effect.mapError(() => failure("upstream_unavailable")),
    );
    for (const model of list.models ?? []) {
      const id = model.name.replace(/^models\//, "").trim();
      if (!/^(?:gemini-.*(?:-image(?:-|$)|nano-banana)|nano-banana(?:-|$))/i.test(id)) continue;
      if (
        model.supportedGenerationMethods &&
        !model.supportedGenerationMethods.includes("generateContent")
      )
        continue;
      models.set(id, { id, name: model.displayName?.trim() || id });
    }
    if (!list.nextPageToken) break;
    url.searchParams.set("pageToken", list.nextPageToken);
  }
  return { models: [...models.values()] };
});
