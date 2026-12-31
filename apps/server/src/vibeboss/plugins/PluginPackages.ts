import {
  ServiceCatalogEntry,
  type ServiceListing,
} from "@t3tools/contracts/vibebossServicePlugins";
import { ForwardCompatibleArray } from "@t3tools/contracts/baseSchemas";
import { serviceDigest } from "@t3tools/shared/VibeBossServicePluginCatalog";
import { manifestProblem } from "@t3tools/shared/VibeBossPluginManifest";
export { manifestProblem };
import { makeAgentDownload } from "@t3tools/shared/VibeBossAgentDownload";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  maxBytes,
  pluginFileLimits as limits,
  pluginFiles as fileNames,
} from "@t3tools/shared/VibeBossCommunityRules";
import { PluginError, PluginListing, PluginManifest } from "@t3tools/contracts/vibebossPlugins";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { makePackageCache } from "../CommunityPackages.ts";
import * as Equal from "effect/Equal";
import { openZipArchive } from "../../zipArchive.ts";

const isPluginError = Schema.is(PluginError);
const catalogSchema = Schema.Struct({
  plugins: Schema.Array(PluginListing),
  services: Schema.optionalKey(ForwardCompatibleArray(ServiceCatalogEntry)),
});
export type Catalog = typeof catalogSchema.Type;

export type Files = Record<(typeof fileNames)[number], string>;
const tooLarge = () => new PluginError({ reason: "too_large" });
const bad = () => new PluginError({ reason: "bad_package" });

export function accepts(schema: unknown, input: unknown): boolean {
  if (!schema || typeof schema !== "object") return false;
  const spec = schema as Record<string, unknown>;
  if (spec.enum !== undefined && (!Array.isArray(spec.enum) || !spec.enum.includes(input)))
    return false;
  switch (spec.type) {
    case "string":
      return typeof input === "string";
    case "integer":
      return Number.isSafeInteger(input);
    case "number":
      return typeof input === "number" && Number.isFinite(input);
    case "boolean":
      return typeof input === "boolean";
    case "array":
      return Array.isArray(input) && input.every((v) => accepts(spec.items, v));
    case "object": {
      const props = spec.properties;
      if (
        !props ||
        typeof props !== "object" ||
        !input ||
        typeof input !== "object" ||
        Array.isArray(input)
      )
        return false;
      const required = spec.required ?? [];
      return (
        Array.isArray(required) &&
        required.every((k) => typeof k === "string" && Object.hasOwn(input, k)) &&
        Object.entries(input).every(
          ([key, value]) =>
            Object.hasOwn(props, key) && accepts((props as Record<string, unknown>)[key], value),
        )
      );
    }
    default:
      return false;
  }
}

const decodeManifest = Schema.decodeEffect(Schema.fromJsonString(PluginManifest));
const projection = Schema.decodeEffect(PluginManifest);
const decodeCatalog = Schema.decodeEffect(Schema.fromJsonString(catalogSchema));
const unpack = Effect.fn("PluginPackage.unpack")(function* (path: string, listing: PluginListing) {
  const archive = yield* openZipArchive(path, bad);
  if (archive.entryCount !== fileNames.length) return yield* bad();
  const files: Partial<Files> = {};
  let remaining = maxBytes;
  for (let i = 0; i < fileNames.length; i++) {
    const entry = yield* archive.next;
    if (
      !entry ||
      !Object.hasOwn(limits, entry.fileName) ||
      Object.hasOwn(files, entry.fileName) ||
      ((entry.externalFileAttributes >>> 16) & 0xf000) === 0xa000
    )
      return yield* bad();
    const name = entry.fileName as keyof Files;
    const limit = Math.min(remaining, limits[name]);
    if (entry.uncompressedSize > limit) return yield* tooLarge();
    const stream = yield* archive.streamEntry(entry);
    const raw = yield* Effect.tryPromise({
      try: async () => {
        let length = 0;
        const blocks: Buffer[] = [];
        for await (const part of stream) {
          length += part.length;
          if (length > limit) throw tooLarge();
          blocks.push(part);
        }
        remaining -= length;
        return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(blocks));
      },
      catch: (e) => (isPluginError(e) ? e : bad()),
    });
    if (!raw.trim()) return yield* bad();
    files[name] = raw;
  }
  if (!files["plugin.json"] || (yield* archive.next) !== null) return yield* bad();
  const manifest = yield* decodeManifest(files["plugin.json"], { onExcessProperty: "error" }).pipe(
    Effect.mapError(bad),
  );
  const advertised = yield* projection(listing).pipe(Effect.mapError(bad));
  if (manifestProblem(manifest) || !Equal.equals(manifest, advertised)) return yield* bad();
  return files as Files;
}, Effect.scoped);

export const makePackages = Effect.gen(function* () {
  const env = yield* HostProcess.Environment;
  const url = env.VIBEBOSS_PLUGIN_MARKET_URL ?? "https://vibeboss.io/data/plugins/index.json";
  const fs = yield* FileSystem.FileSystem,
    cacheFiles = yield* makePackageCache("plugins"),
    download = yield* makeAgentDownload();
  const feed = yield* Effect.cached(
    Effect.gen(function* () {
      const api = yield* Effect.promise(() => import("../CommunityFeed.ts"));
      return { ...api, ...api.config(env, "plugin"), read: yield* api.make };
    }),
  );
  const load = Effect.fn("PluginPackage.load")(
    function* (listing: PluginListing | undefined) {
      if (listing && listing.bytes > maxBytes) return yield* tooLarge();
      const target = yield* cacheFiles.temporary;
      const source = URL.parse(url);
      if (
        !source ||
        source.username ||
        source.password ||
        (source.protocol !== "https:" &&
          !(
            source.protocol === "http:" &&
            ["127.0.0.1", "localhost", "[::1]"].includes(source.hostname)
          ))
      )
        return yield* bad();
      const base =
        listing?.distribution === "community"
          ? (yield* feed).root
          : env.VIBEBOSS_PLUGIN_MARKET_URL
            ? source
            : "https://vibeboss-community.oss-cn-hongkong.aliyuncs.com/plugins/";
      yield* download({
        url: listing ? new URL(listing.digest + ".zip", base).href : source.href,
        path: target,
        checksum: listing?.digest,
        exactBytes: listing?.bytes ?? null,
        maxBytes: listing ? maxBytes : 4 * 1024 * 1024,
        timeout: listing ? "2 minutes" : "10 seconds",
      }).pipe(
        Effect.mapError((e) =>
          listing && e.reason === "size"
            ? tooLarge()
            : new PluginError({ reason: e.reason === "network" ? "offline" : "bad_package" }),
        ),
      );
      return target;
    },
    Effect.mapError((e) => (isPluginError(e) ? e : bad())),
  );
  const catalog = Effect.fn("PluginPackage.catalog")(function* () {
    const raw = yield* fs.readFileString(yield* load(undefined)).pipe(Effect.mapError(bad));
    const api = yield* feed;
    const signed = yield* api.verified(raw, api.official, "plugin").pipe(Effect.mapError(bad));
    const result = yield* decodeCatalog(signed).pipe(Effect.mapError(bad));
    if (api.official && result.plugins.some((p) => p.label === "community" || p.distribution))
      return yield* bad();
    if (
      new Set(result.plugins.map((p) => p.id)).size !== result.plugins.length ||
      result.plugins.some(
        (p) => p.label === "trial" || p.id.startsWith("trial.") || manifestProblem(p),
      )
    )
      return yield* bad();
    const extra = yield* api.read("plugin").pipe(Effect.mapError(bad));
    const host =
      env.VIBEBOSS_PLUGIN_MARKET_URL ??
      "https://vibeboss-community.oss-cn-hongkong.aliyuncs.com/plugins/";
    const image = (value: string) =>
      /^[a-f0-9]{64}\.webp$/u.test(value) ? new URL(value, host).href : value;
    const plugins = result.plugins.map((p) => ({
      ...p,
      ...(p.icon ? { icon: image(p.icon) } : {}),
      ...(p.cover ? { cover: image(p.cover) } : {}),
      screenshots: p.screenshots.map((s) => ({ ...s, url: image(s.url) })),
    }));
    // A local unsigned preview may contain ordinary plugins, never host commands or service routes.
    const taken = new Set(plugins.map((plugin) => plugin.id));
    const services: ServiceListing[] = [];
    if (api.official) {
      for (const service of result.services ?? []) {
        if (taken.has(service.id) || (yield* serviceDigest(service)) !== service.digest) continue;
        taken.add(service.id);
        services.push(service.icon ? { ...service, icon: image(service.icon) } : service);
      }
    }
    if (!extra) return { plugins, services };
    return yield* Effect.try({
      try: () => ({ plugins: api.mergePlugins(plugins, extra.catalog, extra.root), services }),
      catch: (e) => (isPluginError(e) ? e : bad()),
    });
  }, Effect.scoped);
  const retrieve = Effect.fn("PluginPackage.retrieve")(function* (listing: PluginListing) {
    return yield* unpack(yield* load(listing), listing);
  }, Effect.scoped);
  return { catalog, retrieve, decodeCatalog, fileNames };
});
