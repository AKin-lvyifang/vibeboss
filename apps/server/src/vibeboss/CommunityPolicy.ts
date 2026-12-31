import {
  CommunityUnavailable,
  type CommunityHighlights,
  CommunityStats,
  CommunityReviews,
  type CommunityReviewsInput,
  type CommunityPolicyEntry,
  CommunityPolicySnapshot,
  type CommunityPolicyResult,
  CommunityItem,
} from "@t3tools/contracts/vibebossCommunity";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Fiber from "effect/Fiber";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import * as Config from "effect/Config";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as ServerConfig from "../config.ts";
import * as Highlights from "./CommunityHighlights.ts";
import { atomic } from "./RulesVersions.ts";
import { json } from "./SyncStore.ts";
export interface Target {
  readonly item: string;
  readonly version: string;
  readonly digest: string;
}
export interface Service {
  readonly highlights: Effect.Effect<CommunityHighlights, CommunityUnavailable>;
  readonly stats: Effect.Effect<CommunityStats, CommunityUnavailable>;
  readonly reviews: (
    input: CommunityReviewsInput,
  ) => Effect.Effect<CommunityReviews, CommunityUnavailable>;
  readonly rememberDownload: (item: string) => Effect.Effect<void>;
  readonly rescan: Effect.Effect<void>;
  readonly lookup: (
    target: Target,
    fresh?: boolean,
  ) => Effect.Effect<{ online: boolean; entry: CommunityPolicyEntry | null }>;
  readonly changes: Stream.Stream<CommunityPolicySnapshot>;
  readonly setManaged: (kind: "skill" | "plugin", active: boolean) => Effect.Effect<void>;
  readonly recordDownload: (item: string) => Effect.Effect<void>;
  readonly snapshot: (fresh?: boolean) => Effect.Effect<CommunityPolicyResult>;
}
export const Runtime = Context.Reference<Service | undefined>("vibeboss/CommunityPolicy", {
  defaultValue: () => undefined,
});

const decodeStats = Schema.decodeUnknownEffect(CommunityStats);
const decodePage = Schema.decodeUnknownEffect(CommunityReviews);
const decodePolicy = Schema.decodeUnknownEffect(CommunityPolicySnapshot);
const cachedPolicy = Schema.Struct({
  source: Schema.String,
  etag: Schema.String,
  data: CommunityPolicySnapshot,
});
const decodeCached = Schema.decodeUnknownEffect(Schema.fromJsonString(cachedPolicy));
const validId = Schema.is(CommunityItem);
const unavailable = new CommunityUnavailable({});
const production = "https://vibeboss.io/api/vb/community/";
const rank = { delist: 1, disable: 2 };

export function installFailure(entry: CommunityPolicyEntry) {
  return {
    reason: entry.action,
    ...(entry.action === "disable" ? { policyReason: entry.reason } : {}),
  };
}

export function restriction(snapshot: CommunityPolicySnapshot, target: Target) {
  let match: CommunityPolicyEntry | null = null;
  for (const item of snapshot.entries) {
    if (
      item.item !== target.item ||
      (item.version !== "*" && item.version !== target.version) ||
      (item.digest !== undefined && item.digest !== target.digest)
    )
      continue;
    if (!match || rank[item.action] > rank[match.action]) match = item;
  }
  return match;
}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem,
    path = yield* Path.Path,
    config = yield* ServerConfig.ServerConfig;
  const http = HttpClient.withScope(yield* HttpClient.HttpClient);
  const scope = yield* Effect.scope;
  const configured = yield* Config.String("VIBEBOSS_COMMUNITY_URL").pipe(
    Effect.orElseSucceed(() => ""),
  );
  const override = URL.parse(configured);
  const local =
    override?.protocol === "http:" &&
    ["127.0.0.1", "localhost", "[::1]"].includes(override.hostname);
  const base = local ? new URL("/api/vb/community/", override).href : production;
  const dir = path.join(config.stateDir, "vibeboss", "community");
  const policyFile = path.join(dir, "policy.json");
  const current = yield* SubscriptionRef.make<CommunityPolicySnapshot>({
    revision: 0,
    entries: [],
  });
  const managed = new Set<string>();
  let etag = "",
    online = false;
  const restore = yield* Effect.cached(
    Effect.gen(function* () {
      const cached = yield* fs.readFileString(policyFile).pipe(
        Effect.flatMap(decodeCached),
        Effect.orElseSucceed(() => null),
      );
      if (cached?.source === base) {
        etag = cached.etag;
        yield* SubscriptionRef.set(current, cached.data);
      }
    }),
  );
  const read = Effect.fn("Community.read")(
    function* (route: string) {
      const response = yield* http.get(base + route);
      if (response.status !== 200) return yield* unavailable;
      return yield* response.json;
    },
    Effect.scoped,
    Effect.timeout("8 seconds"),
    Effect.mapError(() => unavailable),
  );
  const fetchPolicy = Effect.fn("Community.refresh")(
    function* () {
      const response = yield* http.get(base + "policy", {
        headers: etag ? { "if-none-match": etag } : {},
      });
      if (response.status === 304 && etag) return;
      if (response.status !== 200) return yield* unavailable;
      const data = yield* decodePolicy(yield* response.json);
      const prior = yield* SubscriptionRef.get(current);
      if (data.revision < prior.revision) return yield* unavailable;
      const next = response.headers.etag ?? "";
      yield* atomic(policyFile, json({ source: base, etag: next, data })).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      );
      etag = next;
      if (data.revision !== prior.revision || (!prior.revision && data.entries.length))
        yield* SubscriptionRef.set(current, data);
    },
    Effect.scoped,
    Effect.timeout("5 seconds"),
  );
  let next = 0;
  const refresh = yield* Effect.gen(function* () {
    online = yield* Effect.isSuccess(fetchPolicy());
    next = (yield* Clock.currentTimeMillis) + 15 * 60_000;
  }).pipe(Effect.cachedWithTTL(0));
  const snapshot = Effect.fn("Community.snapshot")(function* (fresh = false) {
    yield* restore;
    if (fresh) yield* Fiber.join(yield* Effect.forkIn(refresh, scope, { startImmediately: true }));
    return { ...(yield* SubscriptionRef.get(current)), online };
  });
  const lookup = Effect.fn("Community.lookup")(function* (target: Target, fresh = false) {
    const data = yield* snapshot(fresh);
    return { online: data.online, entry: restriction(data, target) };
  });
  const mark = Effect.fn("Community.firstDownload")(
    function* (item: string) {
      if (!validId(item)) return false;
      const [kind, id] = item.split(":");
      const parent = path.join(dir, "downloads", kind!);
      const file = path.join(parent, id! + ".json");
      if (yield* fs.exists(file)) return false;
      yield* fs.makeDirectory(parent, { recursive: true });
      return yield* Effect.isSuccess(fs.writeFileString(file, "1", { flag: "wx", mode: 0o600 }));
    },
    Effect.orElseSucceed(() => false),
  );
  const recordDownload = Effect.fn("Community.recordDownload")(function* (item: string) {
    if (!(yield* mark(item))) return;
    const req = HttpClientRequest.post(base + "downloads").pipe(
      HttpClientRequest.bodyText(json({ id: item }), "application/json"),
    );
    yield* http
      .execute(req)
      .pipe(Effect.scoped, Effect.timeout("5 seconds"), Effect.ignore, Effect.forkIn(scope));
  });
  const startPolling = yield* Effect.cached(
    Effect.gen(function* () {
      while (true) {
        yield* Effect.sleep("1 minute");
        if (managed.size && (!online || (yield* Clock.currentTimeMillis) >= next))
          yield* snapshot(true);
      }
    }).pipe(Effect.forkIn(scope)),
  );
  const setManaged = Effect.fn("Community.setManaged")(function* (
    kind: "skill" | "plugin",
    active: boolean,
  ) {
    const start = active && managed.size === 0;
    if (active) managed.add(kind);
    else managed.delete(kind);
    if (start) {
      yield* startPolling;
      yield* snapshot(true).pipe(Effect.forkIn(scope));
    }
  });
  return {
    highlights: yield* Highlights.make,
    lookup,
    snapshot,
    setManaged,
    recordDownload,
    changes: Stream.unwrap(restore.pipe(Effect.as(SubscriptionRef.changes(current)))),
    rescan: SubscriptionRef.update(current, (v) => ({ ...v })),
    rememberDownload: (item: string) => mark(item).pipe(Effect.asVoid),
    stats: read("stats").pipe(
      Effect.flatMap(decodeStats),
      Effect.mapError(() => unavailable),
    ),
    reviews: (input: CommunityReviewsInput) => {
      const query = new URLSearchParams({ item: input.item, limit: String(input.limit ?? 20) });
      if (input.cursor) query.set("cursor", input.cursor);
      return read("reviews?" + query.toString()).pipe(
        Effect.flatMap(decodePage),
        Effect.mapError(() => unavailable),
      );
    },
  } satisfies Service;
});
export const layer = Layer.effect(Runtime, make);
