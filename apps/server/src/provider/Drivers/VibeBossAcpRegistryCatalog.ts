import * as AcpRegistrySupport from "@t3tools/provider-acp-registry/server/AcpRegistrySupport";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { registryNodeWarning } from "./VibeBossRegistryInstall.ts";
import { makeDesktopLaunch } from "./VibeBossDeepSeekDesktop.ts";

const options = Layer.effect(
  AcpRegistrySupport.AcpRegistryHostOptions,
  Effect.gen(function* () {
    return { resolveLocalLaunch: yield* makeDesktopLaunch, packageWarning: registryNodeWarning };
  }),
);

export const layer = AcpRegistrySupport.layerFromHost.pipe(Layer.provide(options));
