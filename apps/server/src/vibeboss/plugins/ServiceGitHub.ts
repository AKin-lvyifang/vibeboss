import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import type { ServiceSignIn } from "@t3tools/source-control-core/server/driver";
import { ServicePluginError } from "@t3tools/contracts/vibebossServicePlugins";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { SourceControlDrivers } from "../../sourceControl/builtInDrivers.ts";

const host = "github.com";
const kind = SourceControlProviderKind.make("github");

// Resolve the driver's existing instance lazily, only for an installed GitHub plugin.
export const driverLogin = Effect.gen(function* () {
  const drivers = Option.getOrUndefined(yield* Effect.serviceOption(SourceControlDrivers));
  return drivers
    ? Effect.map(drivers.get(kind), (driver) => driver?.serviceSignIn)
    : Effect.undefined;
});

export const GitHubLogin = Context.Reference<Effect.Effect<ServiceSignIn | undefined>>(
  "vibeboss/plugins/GitHubLogin",
  { defaultValue: () => Effect.undefined },
);

export const makeGitHub = Effect.gen(function* () {
  const driver = yield* Effect.cached(yield* GitHubLogin);
  let enabled = false;
  let current: { app: ServiceSignIn; id: string } | undefined;
  const sync = Effect.gen(function* () {
    const app = yield* driver;
    enabled = app?.enabled === true;
    const id = app ? yield* app.sessionId(host) : undefined;
    if (current?.id === id) return false;
    current = app && id ? { app, id } : undefined;
    return true;
  });
  const signOut = Effect.gen(function* () {
    const app = yield* driver;
    if (!app) return yield* new ServicePluginError({ reason: "unavailable" });
    if (!(yield* Effect.isSuccess(app.signOut(host))))
      return yield* new ServicePluginError({ reason: "failed" });
  });
  const route = (syncLogin: Effect.Effect<void>) => {
    if (!current) return;
    const { app, id } = current;
    // A settings notification may still be queued. Never send an old approval under a new login.
    return Effect.fn("ServiceGitHub.token")(function* (rejected?: string) {
      if (rejected) yield* app.invalidate(host, rejected);
      // HTTP errors from the driver may carry its request. Keep them out of MCP errors and logs.
      const token = yield* Effect.option(app.token(host));
      if (Option.isNone(token)) return yield* new ServicePluginError({ reason: "unavailable" });
      if ((yield* app.sessionId(host)) !== id) {
        yield* syncLogin;
        return undefined;
      }
      return Option.getOrUndefined(token.value);
    });
  };
  return { sync, route, signOut, signedIn: () => !!current, enabled: () => enabled };
});

export type GitHubRoute = NonNullable<ReturnType<Effect.Success<typeof makeGitHub>["route"]>>;
