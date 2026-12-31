#!/usr/bin/env node
import { artwork, encodeArtwork } from "../community/check.ts";
import {
  mediaPath,
  maxBytes,
  pluginFileLimits,
  pluginFiles,
  safeName,
} from "@t3tools/shared/VibeBossCommunityRules";
import {
  ServiceManifest,
  ServiceCatalogEntry,
  type ServiceListing,
} from "@t3tools/contracts/vibebossServicePlugins";
import { serviceDigest } from "@t3tools/shared/VibeBossServicePluginCatalog";
import { MarketText } from "@t3tools/contracts/vibebossMarket";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { PluginListing, PluginManifest } from "@t3tools/contracts/vibebossPlugins";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as Console from "effect/Console";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import JSZip from "jszip";

class BuildError extends Schema.TaggedError<BuildError>()("PluginBuildError", {
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message() {
    return this.detail;
  }
}
const decodeChanges = Schema.decodeEffect(Schema.fromJsonString(MarketText));
const encodeIndex = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      plugins: Schema.Array(PluginListing),
      services: Schema.optionalKey(Schema.Array(ServiceCatalogEntry)),
    }),
  ),
);
const decodeManifest = Schema.decodeEffect(Schema.fromJsonString(PluginManifest));
const decodeListing = Schema.decodeEffect(PluginListing);

const decodeServices = Schema.decodeEffect(Schema.fromJsonString(Schema.Array(ServiceManifest)));
const buildServices = Effect.fn("PluginPreview.buildServices")(function* (
  repo: string,
  output: string,
  plugins: readonly PluginListing[],
) {
  const fs = yield* FileSystem.FileSystem,
    path = yield* Path.Path;
  const source = Effect.fn(function* (name: string, type: "Directory" | "File") {
    const info = yield* fs.lstat(path.join(repo, name)).pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.undefined,
      ),
    );
    if (info && info.type !== type)
      return yield* new BuildError({ detail: "Linked or invalid service path: " + name });
    return info;
  });
  const manifests = (yield* source("services.json", "File"))
    ? yield* decodeServices(yield* fs.readFileString(path.join(repo, "services.json")), {
        onExcessProperty: "error",
      })
    : [];
  const icons = new Set(
    (yield* source("services", "Directory")) && (yield* source("services/icons", "Directory"))
      ? yield* fs.readDirectory(path.join(repo, "services/icons"))
      : [],
  );
  const taken = new Set(plugins.map((plugin) => plugin.id));
  const services: ServiceListing[] = [];
  for (const manifest of manifests) {
    if (manifest.icon !== undefined)
      return yield* new BuildError({
        detail: "Remove the generated icon field from services.json: " + manifest.id,
      });
    const name = manifest.id.slice("vibeboss.".length) + ".png";
    let service = manifest;
    if (icons.delete(name)) {
      const file = "services/icons/" + name;
      const info = yield* source(file, "File");
      if (!info || Number(info.size) > maxBytes)
        return yield* new BuildError({ detail: "Missing service icon or exceeds 50 MB: " + file });
      const data = yield* fs.readFile(path.join(repo, file));
      const { key, bytes } = yield* encodeArtwork(file, data, "serviceIcon").pipe(
        Effect.mapError(({ issue }) => new BuildError({ detail: issue.path + ": " + issue.hint })),
      );
      yield* fs.writeFile(path.join(output, key), bytes);
      service = { ...manifest, icon: key };
    }
    const digest = yield* serviceDigest(service);
    if (!digest || taken.has(service.id))
      return yield* new BuildError({ detail: "Invalid or duplicate service: " + service.id });
    taken.add(service.id);
    services.push({ ...service, digest });
  }
  for (const name of icons)
    return yield* new BuildError({ detail: "No matching service for services/icons/" + name });
  return services;
});

export const build = Effect.fn("PluginPreview.build")(function* ({
  repo,
  output,
}: {
  repo: string;
  output: string;
}) {
  const fs = yield* FileSystem.FileSystem,
    path = yield* Path.Path,
    hash = yield* Digest.Digest;
  const plugins: PluginListing[] = [];
  yield* fs.makeDirectory(output, { recursive: true });
  const base = path.join(repo, "plugins");
  const single = yield* fs.exists(path.join(repo, "plugin.json"));
  const sources = single
    ? [repo]
    : (yield* fs.readDirectory(base))
        .filter((n) => !n.startsWith("."))
        .sort()
        .map((n) => path.join(base, n));
  for (const dir of sources) {
    const zip = new JSZip();
    let manifest: PluginManifest | undefined;
    let unpacked = 0;
    for (const file of pluginFiles) {
      const source = path.join(dir, file);
      if ((yield* fs.realPath(source)) !== path.join(yield* fs.realPath(dir), file))
        return yield* new BuildError({ detail: "Plugin files cannot be links" });
      const size = Number((yield* fs.stat(source)).size);
      if ((unpacked += size) > maxBytes)
        return yield* new BuildError({ detail: "Plugin files exceed 50 MB" });
      if (size > pluginFileLimits[file])
        return yield* new BuildError({ detail: file + " exceeds its size limit" });
      const contents = yield* fs.readFile(source);
      if (file === "plugin.json")
        manifest = yield* decodeManifest(new TextDecoder().decode(contents), {
          onExcessProperty: "error",
        });
      // JSZip can split a UTF-16 surrogate pair when it chunks a string.
      zip.file(file, contents, {
        date: DateTime.toDateUtc(DateTime.makeUnsafe("1980-01-01T00:00:00Z")),
      });
    }
    if (!manifest || plugins.some((p) => p.id === manifest?.id))
      return yield* new BuildError({ detail: "Missing or duplicate plugin" });
    const bytes = yield* Effect.tryPromise({
      try: () => zip.generateAsync({ type: "uint8array", compression: "DEFLATE" }),
      catch: (cause) => new BuildError({ detail: "Packaging failed", cause }),
    });
    if (bytes.length > maxBytes)
      return yield* new BuildError({ detail: "Plugin ZIP exceeds 50 MB" });
    const digest = yield* hash.digestHex(Digest.sha256, bytes);
    const official = !single && manifest.id.startsWith("vibeboss.");
    const files = new Map<string, Uint8Array>();
    const market = path.join(dir, "market");
    if (yield* fs.exists(market)) {
      const root = yield* fs.realPath(dir);
      let total = 0;
      for (const prefix of ["market", "market/screenshots"]) {
        const current = path.join(dir, prefix);
        if (!(yield* fs.exists(current))) continue;
        if ((yield* fs.realPath(current)) !== path.join(root, prefix))
          return yield* new BuildError({ detail: "Linked market directory" });
        for (const name of yield* fs.readDirectory(current)) {
          const file = prefix + "/" + name;
          if (file === "market/screenshots") continue;
          if (
            !safeName(file) ||
            (!mediaPath.test(file) &&
              ![
                "market/about.md",
                "market/about.en.md",
                "market/changes.json",
                "market/captions.json",
              ].includes(file))
          )
            return yield* new BuildError({ detail: "Unknown market file" });
          const target = path.join(dir, file);
          if (
            (yield* fs.realPath(target)) !== path.join(root, file) ||
            (total += Number((yield* fs.stat(target)).size)) > maxBytes
          )
            return yield* new BuildError({ detail: "Linked file or market folder exceeds 50 MB" });
          files.set(file, yield* fs.readFile(target));
        }
      }
    }
    const { assets, media } = yield* artwork(files, files.size > 0);
    for (const [key, data] of assets) yield* fs.writeFile(path.join(output, key), data);
    const read = (key: string) =>
      Buffer.from(files.get("market/" + key) ?? [])
        .toString("utf8")
        .trim();
    const about = read("about.md");
    const change = read("changes.json");
    if (files.size && !about) return yield* new BuildError({ detail: "Missing market/about.md" });
    const listing = yield* decodeListing({
      ...manifest,
      digest,
      bytes: bytes.length,
      author: official ? "VibeBoss" : "Local",
      label: official ? "official" : "community",
      detail: about ? { zh: about, en: read("about.en.md") || about } : manifest.summary,
      ...(change ? { changes: yield* decodeChanges(change) } : {}),
      license: official ? "MIT" : "Local",
      updatedAt: DateTime.formatIso(yield* DateTime.now).slice(0, 10),
      source: official ? "https://github.com/AKin-lvyifang/vibeboss-plugins" : "local",
      ...media,
    });
    yield* fs.writeFile(path.join(output, digest + ".zip"), bytes);
    plugins.push(listing);
  }
  const services = single ? [] : yield* buildServices(repo, output, plugins);
  const index = path.join(output, "index.json");
  yield* fs.writeFileString(
    index + ".tmp",
    yield* encodeIndex({ plugins, ...(services.length ? { services } : {}) }),
  );
  yield* fs.rename(index + ".tmp", index);
  yield* Console.log(index);
});

if (import.meta.main) {
  const command = Command.make(
    "build-plugin-preview",
    { repo: Flag.String("repo"), output: Flag.String("out") },
    build,
  );
  Command.run(command, { version: "1.0.0" }).pipe(
    Effect.provide([NodeServices.layer, NodeCrypto.layer]),
    NodeRuntime.runMain,
  );
}
