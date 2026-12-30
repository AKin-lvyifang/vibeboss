import type {
  AcpSessionRuntimeOptions,
  AcpSpawnInput,
} from "@t3tools/provider-acp/server/AcpSessionRuntime";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { AcpTransportError } from "effect-acp/errors";
import type { AcpRegistrySettings } from "@t3tools/provider-acp-registry/settings";

// Gemini 0.35 treats ACP as interactive even over pipes. NO_BROWSER replaces the
// browser with a terminal prompt on stdout, before the URL and a five-minute wait.
const stopAtLogin: NonNullable<AcpSessionRuntimeOptions["transformStdout"]> = (stdout) =>
  stdout.pipe(
    Stream.decodeText,
    Stream.splitLines,
    Stream.mapEffect((line) =>
      line.endsWith("Please visit the following URL to authorize the application:")
        ? Effect.fail(
            new AcpTransportError({
              operation: "read-input-stream",
              detail: "Gemini CLI requires authentication.",
              cause: undefined,
            }),
          )
        : Effect.succeed(`${line}\n`),
    ),
    Stream.encodeText,
  );

export function geminiProbeOptions(
  settings: AcpRegistrySettings,
  spawn: AcpSpawnInput,
  environment: NodeJS.ProcessEnv,
): Pick<AcpSessionRuntimeOptions, "spawn" | "transformStdout"> {
  if (
    settings.agentId !== "gemini" &&
    !/(?:^|[\\/])gemini(?:\.cmd|\.exe)?$/iu.test(settings.commandPath || spawn.command)
  ) {
    return { spawn };
  }
  return {
    spawn: { ...spawn, env: { ...(spawn.env ?? environment), NO_BROWSER: "true" } },
    transformStdout: stopAtLogin,
  };
}
