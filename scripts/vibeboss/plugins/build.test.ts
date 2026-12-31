import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ServiceCatalogEntry, ServiceManifest } from "@t3tools/contracts/vibebossServicePlugins";
import { serviceDigest } from "@t3tools/shared/VibeBossServicePluginCatalog";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import sharp from "sharp";
import { build } from "./build.ts";

const text = { zh: "示例", en: "Example" };
const service: ServiceManifest = {
  id: "vibeboss.example-docs",
  name: text,
  summary: text,
  example: text,
  about: text,
  author: "VibeBoss",
  version: "1.0.0",
  category: "office",
  auth: { type: "none" },
  connection: { type: "http", url: "https://example.org/mcp" },
  actions: { read: [], write: [], always: [] },
};
const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(ServiceManifest)));
const decode = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      services: Schema.Array(ServiceCatalogEntry),
    }),
  ),
);
const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repo = yield* fs.makeTempDirectoryScoped({ prefix: "service-icons-" });
  const output = path.join(repo, "out");
  const icons = path.join(repo, "services/icons");
  const file = path.join(repo, "services.json");
  yield* fs.makeDirectory(path.join(repo, "plugins"));
  yield* fs.makeDirectory(icons, { recursive: true });
  yield* fs.writeFileString(file, yield* encode([service, { ...service, id: "vibeboss.other" }]));
  return {
    fs,
    path,
    icons,
    file,
    output,
    icon: path.join(icons, "example-docs.png"),
    run: build({ repo, output }),
  };
});
const image = (width: number, height = width) =>
  sharp({ create: { width, height, channels: 4, background: "#345678" } });

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("service icons", (it) => {
  it.effect.each([256, 1024])(
    "includes the %i px icon in the digest and leaves missing icons out",
    (size) =>
      Effect.gen(function* () {
        const { fs, path, icon, output, run } = yield* fixture;
        const hash = yield* Digest.Digest;
        yield* fs.writeFile(icon, yield* Effect.promise(() => image(size).png().toBuffer()));
        yield* run;
        const { services } = yield* decode(
          yield* fs.readFileString(path.join(output, "index.json")),
        );
        const entry = services[0]!;
        if (!entry.icon) return assert.fail("Missing generated icon");
        const data = yield* fs.readFile(path.join(output, entry.icon));
        assert.equal((yield* Effect.promise(() => sharp(data).metadata())).format, "webp");
        assert.equal(entry.icon, (yield* hash.digestHex(Digest.sha256, data)) + ".webp");
        assert.equal(entry.digest, yield* serviceDigest({ ...service, icon: entry.icon }));
        assert.notProperty(services[1]!, "icon");
      }),
  );

  it.effect.each([
    { title: "too small", bytes: () => image(255).png().toBuffer() },
    { title: "too large", bytes: () => image(1025).png().toBuffer() },
    { title: "not square", bytes: () => image(512, 256).png().toBuffer() },
    { title: "renamed JPEG", bytes: () => image(256).jpeg().toBuffer() },
    {
      title: "PNG with animation control",
      bytes: async () => {
        const png = await image(256).png().toBuffer();
        // Insert a two-frame acTL chunk after IHDR. Sharp alone reads the default frame.
        const animation = Buffer.from("000000086163544c0000000200000000f38d9370", "hex");
        return Buffer.concat([png.subarray(0, 33), animation, png.subarray(33)]);
      },
    },
    { title: "corrupt", bytes: () => Promise.resolve(Buffer.from("invalid")) },
  ])("reports the offending file for a $title icon", ({ bytes }) =>
    Effect.gen(function* () {
      const { fs, icon, run } = yield* fixture;
      yield* fs.writeFile(icon, yield* Effect.promise(bytes));
      assert.include(String(yield* Effect.flip(run)), "services/icons/example-docs.png");
    }),
  );

  it.effect("rejects manual icon references and unmatched filenames even without a manifest", () =>
    Effect.gen(function* () {
      const { fs, file, icons, path, run } = yield* fixture;
      yield* fs.writeFileString(
        file,
        yield* encode([{ ...service, icon: "a".repeat(64) + ".webp" }]),
      );
      assert.include(String(yield* Effect.flip(run)), "icon");
      yield* fs.writeFileString(file, yield* encode([service]));
      yield* fs.writeFile(
        path.join(icons, "typo.png"),
        yield* Effect.promise(() => image(256).png().toBuffer()),
      );
      assert.include(String(yield* Effect.flip(run)), "services/icons/typo.png");
      yield* fs.remove(file);
      assert.include(String(yield* Effect.flip(run)), "services/icons/typo.png");
    }),
  );

  it.effect.each([
    "services.json",
    "services",
    "services/icons",
    "services/icons/example-docs.png",
  ])("rejects a symbolic link at %s", (name) =>
    Effect.gen(function* () {
      const { fs, path, file, icon, run } = yield* fixture;
      yield* fs.writeFile(icon, yield* Effect.promise(() => image(256).png().toBuffer()));
      const target = path.join(path.dirname(file), name);
      yield* fs.rename(target, target + ".original");
      yield* fs.symlink(target + ".original", target);
      assert.include(String(yield* Effect.flip(run)), "Linked or invalid service path: " + name);
    }),
  );
});
