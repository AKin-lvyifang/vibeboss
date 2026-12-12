import { NodeHttpServer } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import {
  ChatAttachmentId,
  EnvironmentId,
  ImageGenerationError,
  ImageGeneratorId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import { imageGenerationFromToolItem } from "@t3tools/shared/toolOutput";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpBody, HttpClient, HttpRouter } from "effect/http";
import { threadHtmlRenderAttachmentIds } from "../attachmentStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import { ImageGeneration } from "../vibeboss/ImageGeneration.ts";
import * as McpHttpServer from "./McpHttpServer.ts";
import * as McpSessionRegistry from "./McpSessionRegistry.ts";
import * as McpToolAccessTestkit from "./McpToolAccess.testkit.ts";

const imageId = ImageGeneratorId.make("fixture-provider");
const threadId = ThreadId.make("fixture-image-thread");
const provider = {
  kind: "openaiCompatible",
  baseUrl: "https://images.example.test/v1",
  apiKey: "fake-image-key",
  enabled: true,
  model: "fixture-image-model",
} as const;
const scope = {
  environmentId: EnvironmentId.make("fixture-env"),
  requestNamespace: "fixture-session",
  thread: {
    threadId,
    providerSessionId: "fixture-session",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set<never>(),
  issuedAt: 1,
};
const attachment = {
  type: "image" as const,
  id: ChatAttachmentId.make("fixture-image-thread-12345678-aaaa-4aaa-8aaa-123456789abc"),
  name: "fixture.jpg",
  sizeBytes: 3,
  mimeType: "image/jpeg" as const,
};

it.effect(
  "discovers image generation in normal and proxy sessions, recovers compact success and failure results",
  () =>
    Effect.gen(function* () {
      const settingsContext = yield* Layer.build(ServerSettings.layerTest());
      const settings = Context.get(settingsContext, ServerSettings.ServerSettingsService);
      const sessionContext = yield* Layer.build(McpProviderSessions.layer);
      const sessions = Context.get(sessionContext, McpProviderSessions.McpProviderSessions);
      const serverLayer = McpHttpServer.layerMcpTransport(
        Layer.mergeAll(McpHttpServer.layerImageToolkit, McpHttpServer.layerToolSearch),
      ).pipe(
        Layer.provide(Layer.succeedContext(settingsContext)),
        Layer.provide(Layer.succeedContext(sessionContext)),
        Layer.provide(McpToolAccessTestkit.liveThreadsLayer),
        Layer.provide(
          Layer.mock(ImageGeneration)({
            generate: ({ prompt }) =>
              prompt === "blocked"
                ? Effect.fail(
                    new ImageGenerationError({ code: "content_blocked", model: provider.model }),
                  )
                : Effect.succeed({
                    imageGeneration: {
                      status: "succeeded",
                      attachment,
                      width: 1,
                      height: 1,
                      model: provider.model,
                      elapsedMs: 9,
                      prompt,
                      generatorLabel: "Fixture",
                      savedPath: "/fixture/attachment.jpg",
                    },
                    preview: new Uint8Array([0xff, 0xd8, 0xff]),
                    previewMimeType: attachment.mimeType,
                  }),
          }),
        ),
        Layer.provide(
          Layer.mock(McpSessionRegistry.McpSessionRegistry)({
            resolve: (token) => Effect.succeed(token === "fixture-token" ? scope : undefined),
          }),
        ),
      );
      yield* HttpRouter.serve(serverLayer, { disableListenLog: true, disableLogger: true }).pipe(
        Layer.build,
      );
      const http = yield* HttpClient.HttpClient;
      const connect = Effect.fnUntraced(function* (proxy: boolean) {
        const headers = {
          accept: "application/json, text/event-stream",
          authorization: "Bearer fixture-token",
          ...(proxy ? { "t3-tool-exposure": "deferred-proxy" } : {}),
        };
        const response = yield* http.post("/mcp", {
          headers,
          body: HttpBody.text(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method: "initialize",
              params: {
                protocolVersion: "2025-06-18",
                capabilities: {},
                clientInfo: { name: "fixture", version: "1.0.0" },
              },
            }),
            "application/json",
          ),
        });
        return (method: string, params: object) =>
          http
            .post("/mcp", {
              headers: {
                ...headers,
                "mcp-session-id": response.headers["mcp-session-id"]!,
                "mcp-protocol-version": "2025-06-18",
              },
              body: HttpBody.text(
                JSON.stringify({ jsonrpc: "2.0", id: 2, method, params }),
                "application/json",
              ),
            })
            .pipe(
              Effect.flatMap((reply) => reply.text),
              Effect.map(
                (text) =>
                  text
                    .split("\n")
                    .filter((line) => line.startsWith("data: ") || line.startsWith("{"))
                    .map(
                      (line) =>
                        JSON.parse(line.replace(/^data: /u, "")) as {
                          id: number;
                          result?: {
                            tools?: ReadonlyArray<{ name: string }>;
                            content?: ReadonlyArray<{ type: string; mimeType?: string }>;
                            isError?: boolean;
                            structuredContent?: unknown;
                          };
                        },
                    )
                    .find((entry) => entry.id === 2)?.result,
              ),
            );
      });
      const normal = yield* connect(false);
      const proxy = yield* connect(true);
      const listed = normal("tools/list", {}).pipe(
        Effect.map((value) => value?.tools?.map((tool) => tool.name)),
      );
      const search = proxy("tools/call", {
        name: "tool_search",
        arguments: { query: "generate_image" },
      });
      expect(yield* listed).not.toContain("generate_image");
      expect((yield* search)?.structuredContent).toEqual({ tools: [] });
      yield* settings.updateSettings({ imageGenerators: { [imageId]: provider } });
      expect(yield* listed).toContain("generate_image");
      expect((yield* search)?.structuredContent).toMatchObject({
        tools: [{ name: "generate_image" }],
      });

      const call = (prompt: string) =>
        proxy("tools/call", {
          name: "tool_call",
          arguments: { name: "generate_image", arguments: { prompt } },
        });
      const success = yield* call("Draw a square");
      expect(success?.content).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: "image", mimeType: "image/jpeg" }),
        ]),
      );
      const recorded = yield* sessions.takeToolResult(threadId, "generate_image", {
        prompt: "Draw a square",
      });
      const item = { toolName: "t3-code.generate_image", output: recorded };
      expect(imageGenerationFromToolItem(item)).toMatchObject({ status: "succeeded", attachment });
      expect(threadHtmlRenderAttachmentIds(threadId, [item])).toEqual([attachment.id]);
      expect(recorded).not.toHaveProperty("content");

      const failed = yield* call("blocked");
      expect(failed?.isError).toBe(true);
      expect(failed?.structuredContent).toMatchObject({
        imageGeneration: { code: "content_blocked" },
      });
      expect(
        yield* sessions.takeToolResult(threadId, "generate_image", { prompt: "blocked" }),
      ).toMatchObject({
        isError: true,
        imageGeneration: { status: "failed", code: "content_blocked" },
      });
      yield* settings.updateSettings({
        imageGenerators: { [imageId]: { ...provider, enabled: false } },
      });
      expect(yield* listed).not.toContain("generate_image");
      expect((yield* search)?.structuredContent).toEqual({ tools: [] });
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
);
