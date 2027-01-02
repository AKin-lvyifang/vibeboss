import type { ServerProviderUpdatedPayload } from "@t3tools/contracts/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as ProviderInstallation from "../providerInstallation.ts";

export const layer = (acpPresets: NonNullable<ServerProviderUpdatedPayload["acpPresets"]> = []) =>
  Layer.succeed(ProviderInstallation.ProviderInstallation, {
    bindOnboardingAgents: Effect.void,
    detectAcpPresets: Effect.fn("TestProviderInstallation.detectAcpPresets")(() =>
      Effect.succeed({ providers: [], acpPresets }),
    ),
    start: Effect.fn("TestProviderInstallation.start")(() =>
      Effect.die("Unexpected provider installation"),
    ),
    cancel: Effect.fn("TestProviderInstallation.cancel")(() =>
      Effect.die("Unexpected provider install cancellation"),
    ),
    remove: Effect.fn("TestProviderInstallation.remove")(() =>
      Effect.die("Unexpected provider removal"),
    ),
    subscribe: () => Stream.empty,
  });
