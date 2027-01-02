import { makeDeepSeekPaths } from "../VibeBossDeepSeekRuntime.ts";
import * as AcpRegistrySupport from "@t3tools/provider-acp-registry/server/AcpRegistrySupport";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { registryNodeWarning } from "./VibeBossRegistryInstall.ts";
import { makeDesktopLaunch } from "./VibeBossDeepSeekDesktop.ts";

const options = Layer.effect(
  AcpRegistrySupport.AcpRegistryHostOptions,
  Effect.gen(function* () {
    const paths = yield* makeDeepSeekPaths;
    return {
      resolveManagedLaunch: Effect.fn("DeepSeek.resolveManagedLaunch")(
        (executable: string, args: ReadonlyArray<string>) =>
          executable === "dsh" &&
          ((args.length === 2 && args[0] === "--profile" && args[1] === "acp") ||
            (args.length === 1 && args[0] === "--version"))
            ? paths.current.pipe(
                Effect.map((runtime) =>
                  runtime ? { node: runtime.node, args: [runtime.script] } : undefined,
                ),
              )
            : Effect.undefined,
      ),
      resolveLocalLaunch: yield* makeDesktopLaunch,
      packageWarning: registryNodeWarning,
    };
  }),
);

export const layer = AcpRegistrySupport.layerFromHost.pipe(Layer.provide(options));
