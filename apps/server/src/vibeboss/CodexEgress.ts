import type * as CodexClient from "effect-codex-app-server/client";
import * as Effect from "effect/Effect";
import type { EgressRoute } from "@t3tools/shared/VibeBossEgress";
import {
  codexRouteBaseUrl,
  withCodexAppServerClient,
  type makeCodexAppServerHelper,
} from "../provider/CodexProvider.ts";
import { ensureServiceEgress, guardEnabled } from "./ClaudeEgress.ts";

/** Ask the local app-server for the configuration that applies to this checkout before sending a model request. */
const readTarget = Effect.fn("VibeBossEgress.readCodexTarget")(
  function* (
    client: CodexClient.CodexAppServerClient["Service"],
    cwd: string | null | undefined,
    environmentBaseUrl: string | undefined,
  ) {
    const config = yield* client.request("config/read", {
      ...(cwd ? { cwd } : {}),
      includeLayers: false,
    });
    const base = codexRouteBaseUrl(config.config, environmentBaseUrl);
    if (typeof base === "string") {
      const url = URL.parse(base);
      return url && (url.protocol === "https:" || url.protocol === "http:") ? url.origin : "";
    }
    if (base === undefined) return "";
    const { account } = yield* client.request("account/read", {});
    return account?.type === "chatgpt"
      ? "https://chatgpt.com"
      : account?.type === "apiKey"
        ? "https://api.openai.com"
        : "";
  },
  Effect.timeout("5 seconds"),
  Effect.orElseSucceed(() => ""),
);

export const checkCodexClientEgress = Effect.fn("VibeBossEgress.checkCodexClient")(function* (
  client: CodexClient.CodexAppServerClient["Service"],
  cwd: string | null | undefined,
  route: EgressRoute | undefined,
  environmentBaseUrl: string | undefined,
) {
  if (guardEnabled())
    yield* ensureServiceEgress("openai", yield* readTarget(client, cwd, environmentBaseUrl), route);
});

export const checkCodexGenerationEgress = Effect.fn("VibeBossEgress.checkCodexGeneration")(
  function* (
    input: Parameters<typeof withCodexAppServerClient>[0],
    route: EgressRoute | undefined,
    managed: boolean,
    helper?: Effect.Success<ReturnType<typeof makeCodexAppServerHelper>>,
  ) {
    if (!guardEnabled()) return;
    const read = (client: CodexClient.CodexAppServerClient["Service"]) =>
      readTarget(client, input.cwd, input.environment?.OPENAI_BASE_URL);
    const target = managed
      ? "https://api.openai.com"
      : yield* (
          helper
            ? helper.withClient(input, read)
            : withCodexAppServerClient(input).pipe(Effect.flatMap(({ client }) => read(client)))
        ).pipe(
          Effect.timeout("15 seconds"),
          Effect.orElseSucceed(() => ""),
        );
    yield* ensureServiceEgress("openai", target, route);
  },
);
