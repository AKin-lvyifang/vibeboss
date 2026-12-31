import { CommunityUnavailable } from "@t3tools/contracts/vibebossCommunity";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { verifyHighlights } from "@t3tools/shared/VibeBossCommunityHighlights";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as HttpClient from "effect/http/HttpClient";
import * as Stream from "effect/Stream";
import { config } from "./CommunityFeed.ts";

const unavailable = new CommunityUnavailable({});

export const make = Effect.gen(function* () {
  const { root, key } = config(yield* HostProcess.Environment, "skill");
  const http = HttpClient.withScope(yield* HttpClient.HttpClient);
  const read = Effect.fn("Community.highlights")(
    function* () {
      if (!key) return yield* unavailable;
      const response = yield* http.get(new URL("highlights.json", root).href);
      if (response.status !== 200) return yield* unavailable;
      let bytes = 0;
      const chunks = yield* response.stream.pipe(
        Stream.tap((chunk) => {
          bytes += chunk.byteLength;
          return bytes > 2 * 1024 * 1024 ? Effect.fail(unavailable) : Effect.void;
        }),
        Stream.runCollect,
      );
      return yield* Effect.tryPromise({
        try: () => verifyHighlights(Buffer.concat(chunks).toString("utf8"), key),
        catch: () => unavailable,
      });
    },
    Effect.scoped,
    Effect.timeout("8 seconds"),
    Effect.mapError(() => unavailable),
  );
  return yield* Effect.cachedWithTTL(read(), (exit) => (Exit.isSuccess(exit) ? "5 minutes" : 0));
});
