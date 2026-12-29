import type * as CodexClient from "effect-codex-app-server/client";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { EgressRoute } from "@t3tools/shared/VibeBossEgress";
import {
  withCodexAppServerClient,
  type makeCodexAppServerHelper,
} from "../provider/CodexProvider.ts";
import { codexEgressTarget, codexEnvironmentBaseUrl } from "./CodexRoute.ts";
import { ensureServiceEgress, guardEnabled } from "./ClaudeEgress.ts";

// Only what routing needs: a value this build does not know elsewhere in the config must not block Codex.
const decodeConfigRead = Schema.decodeUnknownEffect(Schema.Struct({ config: Schema.Unknown }));
const decodeAccountRead = Schema.decodeUnknownEffect(
  Schema.Struct({
    account: Schema.optionalKey(Schema.NullOr(Schema.Struct({ type: Schema.String }))),
  }),
);

// A cold app-server can take several seconds here, longer on Windows.
const READ_TIMEOUT = "15 seconds";
const GENERATION_READ_TIMEOUT = "30 seconds";

type CodexTarget =
  | { readonly url: string }
  /** Why no address could be read; shown in the block message. */
  | { readonly unknown: string };

const readStep = <A, E, R>(step: string, effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.timeout(READ_TIMEOUT),
    Effect.mapError((error) =>
      Cause.isTimeoutError(error)
        ? `${step} 超时 / ${step} timed out`
        : `${step} 失败 / ${step} failed`,
    ),
  );

/** Ask the local app-server for the configuration that applies to this checkout before sending a model request. */
export const readCodexTarget = Effect.fn("VibeBossEgress.readCodexTarget")(
  function* (
    client: Pick<CodexClient.CodexAppServerClient["Service"], "raw">,
    cwd: string | null | undefined,
    environmentBaseUrl: string | undefined,
    httpPac: boolean,
  ): Effect.fn.Return<CodexTarget, string> {
    const { config } = yield* readStep(
      "config/read",
      client.raw
        .request("config/read", { ...(cwd ? { cwd } : {}), includeLayers: false })
        .pipe(Effect.flatMap(decodeConfigRead)),
    );
    const url = codexEgressTarget(config, environmentBaseUrl, httpPac);
    if (url) return { url };
    if (url === undefined)
      return {
        unknown: environmentBaseUrl?.trim()
          ? "Codex 配置的服务地址无效，或与环境变量 OPENAI_BASE_URL 不一致 / the Codex base URL is invalid or conflicts with OPENAI_BASE_URL"
          : "Codex 配置的服务地址无效或缺失 / the Codex base URL is invalid or missing",
      };
    const { account } = yield* readStep(
      "account/read",
      client.raw.request("account/read", {}).pipe(Effect.flatMap(decodeAccountRead)),
    );
    if (account?.type === "chatgpt") return { url: "https://chatgpt.com" };
    if (account?.type === "apiKey") return { url: "https://api.openai.com" };
    return {
      unknown: account
        ? `不认识的 Codex 账号类型 ${account.type} / unsupported Codex account type ${account.type}`
        : "Codex 未登录 / Codex is not signed in",
    };
  },
  Effect.catch((unknown) => Effect.succeed<CodexTarget>({ unknown })),
);

const ensureTarget = (target: CodexTarget, route: EgressRoute | undefined) =>
  "url" in target
    ? ensureServiceEgress("openai", target.url, route)
    : ensureServiceEgress("openai", "", route, target.unknown);

export const checkCodexClientEgress = Effect.fn("VibeBossEgress.checkCodexClient")(function* (
  client: CodexClient.CodexAppServerClient["Service"],
  cwd: string | null | undefined,
  route: EgressRoute | undefined,
  environmentBaseUrl: string | undefined,
) {
  if (guardEnabled())
    yield* ensureTarget(
      yield* readCodexTarget(client, cwd, environmentBaseUrl, !!route?.pacScript),
      route,
    );
});

export const checkCodexGenerationEgress = Effect.fn("VibeBossEgress.checkCodexGeneration")(
  function* (
    input: Parameters<typeof withCodexAppServerClient>[0],
    route: EgressRoute | undefined,
    managed: boolean,
    helper?: Effect.Success<ReturnType<typeof makeCodexAppServerHelper>>,
  ) {
    if (!guardEnabled()) return;
    const read = ({
      client,
      initialize,
    }: Effect.Success<ReturnType<typeof withCodexAppServerClient>>) =>
      readCodexTarget(
        client,
        input.cwd,
        codexEnvironmentBaseUrl(input.environment, initialize.userAgent),
        !!route?.pacScript,
      );
    const target: CodexTarget = managed
      ? { url: "https://api.openai.com" }
      : yield* (
          helper
            ? helper.withClient(input, read)
            : withCodexAppServerClient(input).pipe(Effect.flatMap(read))
        ).pipe(
          Effect.timeout(GENERATION_READ_TIMEOUT),
          Effect.catch((error) =>
            Effect.succeed<CodexTarget>({
              unknown: Cause.isTimeoutError(error)
                ? "启动 Codex 超时 / starting Codex timed out"
                : "Codex 启动失败 / Codex failed to start",
            }),
          ),
        );
    yield* ensureTarget(target, route);
  },
);
