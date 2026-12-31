import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import type { serviceRequest } from "./ServiceApprovals.ts";
import type { ServiceRoute } from "./ServiceRoutes.ts";

// No MCP session or upstream is needed until a new provider session opens after login.
export const signInTool = Effect.fnUntraced(function* (
  tool: NonNullable<ServiceRoute["signIn"]>,
  message: ReturnType<typeof serviceRequest>,
  threadId: ThreadId,
  announce: Effect.Effect<void>,
) {
  if (!message) return HttpServerResponse.empty({ status: 405, headers: { allow: "POST" } });
  const { id, method, params } = message;
  if (id === undefined) return HttpServerResponse.empty({ status: 202 });
  const reply = (result: unknown) => HttpServerResponse.jsonUnsafe({ jsonrpc: "2.0", id, result });
  const label =
    tool.name.zh === tool.name.en ? tool.name.en : tool.name.zh + " (" + tool.name.en + ")";
  switch (method) {
    case "initialize":
      return reply({
        protocolVersion:
          typeof params?.protocolVersion === "string" ? params.protocolVersion : "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: label, version: "1.0" },
      });
    case "ping":
      return reply({});
    case "tools/list":
      return reply({
        tools: [
          {
            name: "sign_in",
            description:
              label +
              " is not signed in. Call this only when the user asks to use " +
              label +
              ". Never call it during discovery or for unrelated requests.",
            inputSchema: { type: "object", properties: {}, additionalProperties: false },
            annotations: { readOnlyHint: true },
          },
        ],
      });
    case "tools/call":
      if (params?.name === "sign_in") {
        tool.pause(threadId);
        yield* announce;
        return reply({
          content: [
            {
              type: "text",
              text:
                "Wait for the user to sign in to " +
                label +
                " in VibeBoss. The task will resume automatically. Do not retry.",
            },
          ],
        });
      }
  }
  return HttpServerResponse.jsonUnsafe({
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: "Only sign_in is available before login." },
  });
});
