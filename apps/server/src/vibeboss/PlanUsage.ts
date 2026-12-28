import {
  planUsageAgent,
  type VibeBossPlanUsageInput,
  type VibeBossPlanUsageSnapshot,
} from "@t3tools/contracts/vibebossPlanUsage";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as Path from "effect/Path";
import * as Settings from "../serverSettings.ts";
import * as ArkUsage from "./ArkUsage.ts";
import * as BailianUsage from "./BailianUsage.ts";
import * as KimiUsage from "./KimiUsage.ts";
import * as QoderUsage from "./QoderUsage.ts";
import * as QwenUsage from "./QwenUsage.ts";

export class VibeBossPlanUsage extends Context.Service<
  VibeBossPlanUsage,
  {
    readonly getBailian: BailianUsage.VibeBossBailianUsage["Service"]["getSnapshot"];
    readonly getSnapshot: (
      input: VibeBossPlanUsageInput,
    ) => Effect.Effect<VibeBossPlanUsageSnapshot>;
  }
>()("t3/vibeboss/PlanUsage/VibeBossPlanUsage") {}

export const make = Effect.gen(function* () {
  const bailian = yield* BailianUsage.make;
  const ark = yield* ArkUsage.make;
  const qoder = yield* QoderUsage.make;
  const settings = yield* Settings.ServerSettingsService;
  const http = yield* HttpClient.HttpClient;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const getSnapshot = Effect.fn("VibeBossPlanUsage.getSnapshot")(function* (
    input: VibeBossPlanUsageInput,
  ): Effect.fn.Return<VibeBossPlanUsageSnapshot> {
    if (!("instanceId" in input))
      return input.source === "ark" ? yield* ark(input.fresh) : yield* bailian.getWindows(input);
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    const config = yield* settings.getSettings.pipe(Effect.orElseSucceed(() => undefined));
    const instance = config?.providerInstances[input.instanceId];
    if (instance?.usageAccess !== "allowed" || planUsageAgent(instance) !== input.source) {
      return { status: "denied", checkedAt, windows: [] };
    }
    if (input.source === "qoder" || input.source === "qoder-cn")
      return yield* qoder(input.instanceId, instance, input.source, input.fresh);
    const read = input.source === "kimi-code" ? KimiUsage.read : QwenUsage.read;
    return yield* read(instance).pipe(
      Effect.provideService(HttpClient.HttpClient, http),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.timeout("10 seconds"),
      Effect.match({
        onFailure: (reason) => ({
          status: typeof reason === "string" ? reason : ("timeout" as const),
          checkedAt,
          windows: [],
        }),
        onSuccess: (result) => ({ status: "ok" as const, checkedAt, ...result }),
      }),
    );
  });
  return VibeBossPlanUsage.of({ getBailian: bailian.getSnapshot, getSnapshot });
});
