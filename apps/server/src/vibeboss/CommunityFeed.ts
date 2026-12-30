import { makeAgentDownload } from "@t3tools/shared/VibeBossAgentDownload";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  parseCatalog,
  releaseKeys,
  storageOrigin,
  verifyIndex,
  mergePlugins,
  mergeSkills,
} from "@t3tools/shared/VibeBossCommunityCatalog";
import type { Kind } from "@t3tools/shared/VibeBossCommunityRules";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export { mergePlugins, mergeSkills };
export class FeedError extends Schema.TaggedError<FeedError>()("CommunityFeedError", {}) {}
const fail = () => new FeedError({});
export function config(env: Readonly<Record<string, string | undefined>>, kind: Kind) {
  const local = env.VIBEBOSS_COMMUNITY_CATALOG_URL;
  const override =
    kind === "skill" ? env.VIBEBOSS_SKILL_MARKET_URL : env.VIBEBOSS_PLUGIN_MARKET_URL;
  const url = local ? URL.parse(local) : null;
  const loopback =
    url &&
    url.protocol === "http:" &&
    ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname) &&
    !url.username &&
    !url.password;
  const preview =
    override && /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\//u.test(override);
  const root = new URL(kind + "s/community/", loopback ? url : storageOrigin).href;
  const key = loopback
    ? (env.VIBEBOSS_COMMUNITY_TEST_PUBLIC_KEY ?? "")
    : preview
      ? ""
      : releaseKeys.community;
  const official = preview ? (loopback ? key : "") : releaseKeys.official || "unconfigured";
  return { root, key, official };
}
export const verified = (raw: string, key: string, kind: Kind) =>
  key
    ? Effect.tryPromise({ try: () => verifyIndex(raw, key, kind, "official"), catch: fail })
    : Effect.succeed(raw);
export const make = Effect.gen(function* () {
  const env = yield* HostProcess.Environment,
    fs = yield* FileSystem.FileSystem,
    path = yield* Path.Path,
    download = yield* makeAgentDownload();
  return Effect.fn("CommunityFeed.read")(
    function* (kind: Kind) {
      const { root, key } = config(env, kind);
      if (!key) return undefined;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "vb-feed-" });
      const target = path.join(dir, "index");
      yield* download({
        url: new URL("index.json", root).href,
        path: target,
        checksum: undefined,
        exactBytes: null,
        maxBytes: 8 * 1024 * 1024,
        timeout: "10 seconds",
      });
      const raw = yield* fs.readFileString(target);
      const catalog = yield* Effect.tryPromise({
        try: async () => parseCatalog(await verifyIndex(raw, key, kind, "community")),
        catch: fail,
      });
      if (catalog.kind !== kind) return yield* fail();
      return { catalog, root };
    },
    Effect.scoped,
    Effect.mapError(fail),
  );
});
