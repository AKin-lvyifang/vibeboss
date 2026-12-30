import { satisfiesSemverRange } from "@t3tools/shared/semver";
import * as Effect from "effect/Effect";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import type { AcpRegistryError } from "@t3tools/provider-acp-registry/server/AcpRegistrySupport";

const decodeEngines = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ engines: Schema.Struct({ node: Schema.String }) })),
);

// npm normally only warns about engines. Check the CLI's own Node, not the bundled server runtime.
export const registryNodeWarning = Effect.fn("VibeBossRegistryInstall.nodeWarning")(function* (
  agentId: string,
  manifest: Effect.Effect<string, PlatformError.PlatformError>,
  readNodeVersion: Effect.Effect<string, AcpRegistryError>,
) {
  if (agentId !== "kimi-code") return undefined;
  const range = decodeEngines(yield* manifest.pipe(Effect.orElseSucceed(() => "")));
  if (range._tag === "None") return undefined;
  const required = range.value.engines.node;
  const version = (yield* readNodeVersion.pipe(Effect.orElseSucceed(() => ""))).trim();
  return satisfiesSemverRange(version, required)
    ? undefined
    : `Kimi Code requires Node.js ${required}. Update Node.js on this computer and try again.`;
});
