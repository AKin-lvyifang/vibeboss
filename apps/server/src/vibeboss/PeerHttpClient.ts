import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as PeerNameLookup from "../peer/PeerNameLookup.ts";

export class PeerHttpClient extends Context.Service<PeerHttpClient, HttpClient.HttpClient>()(
  "t3/vibeboss/PeerHttpClient",
) {}

/** Wrap a peer request for instrumentation while preserving the peer transport. */
export const WrapFetch = Context.Reference<
  (next: typeof globalThis.fetch) => typeof globalThis.fetch
>("t3/vibeboss/PeerHttpClient/WrapFetch", { defaultValue: () => (next) => next });

/** All authenticated peer requests share the peer DNS gate, route selection and redirect policy. */
export const layer = Layer.effect(
  PeerHttpClient,
  Effect.gen(function* () {
    const httpClient = yield* HttpClient.HttpClient;
    const clock = yield* Clock.clockWith(Effect.succeed);
    const peerNameResolver =
      (yield* PeerNameLookup.Resolver) ??
      (yield* Effect.acquireRelease(
        Effect.all({
          executable: HostProcess.ExecutablePath,
          isExecutable: HostProcess.IsExecutable,
          environment: HostProcess.Environment,
        }).pipe(Effect.map(PeerNameLookup.makeWorkerResolver)),
        (resolver) => Effect.sync(resolver.close),
      ));
    const peerNames = PeerNameLookup.make(peerNameResolver, () => clock.currentTimeMillisUnsafe());
    const peerFetch = yield* Effect.acquireRelease(
      Effect.sync(() => PeerNameLookup.makeFetch(peerNames.lookup)),
      (made) => Effect.promise(() => made.close()),
    );
    const wrap = yield* WrapFetch;
    const fetch = wrap(peerFetch.fetch);
    return HttpClient.transform(httpClient, (response) =>
      response.pipe(
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
        Effect.provideService(FetchHttpClient.Fetch, fetch),
      ),
    );
  }),
);
