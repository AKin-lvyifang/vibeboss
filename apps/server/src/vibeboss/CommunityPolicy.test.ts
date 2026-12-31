import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { fakeSourceControlDriverInstance } from "@t3tools/source-control-testing/fakeSourceControlDriver";
import * as McpSchema from "effect/ai/McpSchema";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ServerConfig from "../config.ts";
import * as McpClientInput from "../mcp/McpClientInput.ts";
import * as Drivers from "../sourceControl/builtInDrivers.ts";
import * as Policy from "./CommunityPolicy.ts";
import * as CommunityPublish from "./CommunityPublish.ts";
import * as SkillMarket from "./SkillMarket.ts";

const highlightsFixture = Effect.gen(function* () {
  const keys = yield* Effect.promise(() =>
    crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]),
  );
  assert("publicKey" in keys);
  const publicKey = yield* Effect.promise(() => crypto.subtle.exportKey("spki", keys.publicKey));
  const base = "http://127.0.0.1:9011/";
  const env = {
    VIBEBOSS_COMMUNITY_CATALOG_URL: base,
    VIBEBOSS_COMMUNITY_TEST_PUBLIC_KEY: Buffer.from(publicKey).toString("base64"),
    VIBEBOSS_SKILL_MARKET_URL: base + "skills/index.json",
  };
  const sign = Effect.fnUntraced(function* (purpose: string, data: unknown) {
    const payload = JSON.stringify(data);
    const bytes = new TextEncoder().encode("vibeboss/" + purpose + "/1\n" + payload);
    const signature = yield* Effect.promise(() =>
      crypto.subtle.sign("Ed25519", keys.privateKey, bytes),
    );
    return { payload, signature: Buffer.from(signature).toString("base64") };
  });
  return { env, sign, url: base + "skills/community/highlights.json" };
});
const highlightsRuntime = ServerConfig.layerTest(import.meta.dirname, {
  prefix: "highlights-",
}).pipe(Layer.provideMerge(NodeServices.layer), Layer.provideMerge(NodeCrypto.layer));
const updatedAt = "2026-12-31T00:00:00.000Z";

it.effect(
  "reads signed highlights, drops only invalid content and caches successful reads briefly",
  () =>
    Effect.gen(function* () {
      const { env, sign, url } = yield* highlightsFixture;
      const reason = { zh: "适合撰写报告", en: "For reports" };
      const voice = { source: "Example", date: "2026-12-30", text: reason };
      const voices = [1, 2, 3].map((i) => ({ ...voice, url: "https://example.org/" + i }));
      const signed = yield* sign("community/highlights", {
        format: 1,
        updatedAt,
        future: 1,
        items: {
          "skill:docx": {
            reason: { ...reason, more: "future" },
            future: true,
            voices: [{ ...voice, url: "http://example.org/plain" }, ...voices],
          },
          "plugin:vibeboss.kanban": { reason, voices: voices.slice(0, 2) },
          "skill:broken": { reason: { ...reason, en: "x".repeat(3000) } },
          "skill:invalid": null,
          "bad key": { reason },
        },
        repos: { "example/skills": { stars: 0, future: 1 }, "example/bad": { stars: -1 } },
      });
      let requests = 0;
      const http = HttpClient.make((req) => {
        assert.strictEqual(req.url, url);
        requests++;
        return Effect.succeed(HttpClientResponse.fromWeb(req, Response.json(signed)));
      });
      yield* Effect.gen(function* () {
        const service = (yield* Policy.Runtime)!;
        assert.strictEqual(requests, 0);
        const result = yield* service.highlights;
        assert.deepEqual(result.items, {
          "skill:docx": { reason, voices },
          "plugin:vibeboss.kanban": { reason },
        });
        assert.deepEqual(result.repos, { "example/skills": { stars: 0 } });
        yield* service.highlights;
        assert.strictEqual(requests, 1);
        yield* TestClock.adjust("5 minutes");
        yield* service.highlights;
        assert.strictEqual(requests, 2);
      }).pipe(
        Effect.provide(Policy.layer),
        Effect.provideService(HttpClient.HttpClient, http),
        Effect.provideService(HostProcess.Environment, env),
      );
    }).pipe(Effect.provide(highlightsRuntime)),
);

it.effect(
  "isolates unavailable highlights from the skill list, stats and policy and retries after failure",
  () =>
    Effect.gen(function* () {
      const { env, sign, url } = yield* highlightsFixture;
      const document = { format: 1, updatedAt, items: {}, repos: {} };
      const wrongPurpose = yield* sign("community/skill", document);
      const valid = yield* sign("community/highlights", document);
      const official = yield* sign("official/skill", {
        format: 1,
        updatedAt,
        packageBase: "packages/",
        groups: [],
        featured: [],
        skills: [],
      });
      const feed = yield* sign("community/skill", {
        format: 1,
        kind: "skill",
        run: "test",
        checkedAt: updatedAt,
        items: [],
        results: [],
        bindings: [],
        garbage: [],
      });
      const pending = yield* Deferred.make<void>();
      const http = HttpClient.make((req) => {
        const json = (data: unknown, status = 200) =>
          Effect.succeed(HttpClientResponse.fromWeb(req, Response.json(data, { status })));
        if (req.url === env.VIBEBOSS_SKILL_MARKET_URL) return json(official);
        if (req.url.endsWith("/skills/community/index.json")) return json(feed);
        if (req.url.endsWith("/stats")) return json({ asOf: 123, items: {} });
        if (req.url.endsWith("/policy")) return json({ revision: 7, entries: [] });
        assert.strictEqual(req.url, url);
        if (mode === "missing") return json({}, 404);
        if (mode === "wrong purpose") return json(wrongPurpose);
        if (mode === "tampered") return json({ ...valid, payload: valid.payload + " " });
        if (mode === "timeout")
          return Deferred.succeed(pending, undefined).pipe(Effect.andThen(Effect.never));
        return json(valid);
      });
      let mode = "missing";
      yield* Effect.gen(function* () {
        const service = (yield* Policy.Runtime)!;
        for (mode of ["missing", "wrong purpose", "tampered"]) {
          assert.strictEqual((yield* Effect.flip(service.highlights))._tag, "CommunityUnavailable");
        }
        mode = "timeout";
        const reading = yield* Effect.forkScoped(Effect.flip(service.highlights));
        yield* Deferred.await(pending);
        const market = yield* SkillMarket.make;
        assert.isFalse((yield* market.list({})).offline);
        assert.strictEqual((yield* service.stats).asOf, 123);
        assert.strictEqual((yield* service.snapshot(true)).revision, 7);
        yield* TestClock.adjust("8 seconds");
        assert.strictEqual((yield* Fiber.join(reading))._tag, "CommunityUnavailable");
        mode = "ready";
        assert.deepEqual(yield* service.highlights, document);
      }).pipe(
        Effect.provide(Policy.layer),
        Effect.provideService(HttpClient.HttpClient, http),
        Effect.provideService(HostProcess.Environment, env),
        Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(env))),
      );
    }).pipe(Effect.provide(highlightsRuntime)),
);

it.effect("rejects incomplete translations before public approval but still allows delisting", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    const market = path.join(root, "note", "market");
    yield* fs.makeDirectory(market, { recursive: true });
    yield* fs.writeFileString(path.join(market, "about.md"), "笔记");
    const request = yield* Ref.make<McpSchema.InputRequired | undefined>(undefined);
    const submit = (kind: "skill" | "plugin", remove = false, requestState?: string) =>
      CommunityPublish.publish(
        root,
        "thread",
        { kind, dir: "note", repoId: 33, remove },
        Effect.succeed(true),
      ).pipe(
        Effect.provideService(McpClientInput.McpClientInput, { request }),
        Effect.provideService(McpSchema.McpRequestContext, {
          clientId: 1,
          protocolVersion: "2026-07-28",
          clientCapabilities: new McpSchema.ClientCapabilities({ elicitation: {} }),
          ...(requestState
            ? { requestState, inputResponses: { "community-publish": { action: "accept" } } }
            : {}),
        }),
      );
    const english = path.join(market, "about.en.md");
    const manifest = path.join(root, "note", "plugin.json");
    yield* fs.writeFileString(english, "Note");
    yield* fs.writeFileString(
      manifest,
      '{"id":"demo.note","version":"1.0.0","name":{"zh":"笔记"},"tools":[{"description":{"en":"Load"}}],"permissions":[{"kind":"storage","reason":{"zh":"保存"}}]}',
    );
    const plugin = yield* Effect.flip(submit("plugin"));
    for (const part of [
      "plugin.json",
      "name.en",
      "tools[0].description.zh",
      "permissions[0].reason.en",
    ])
      assert.include(plugin.message, part);
    assert.isUndefined(yield* Ref.get(request));
    yield* fs.remove(manifest);
    yield* fs.writeFileString(
      path.join(market, "listing.json"),
      '{"id":"demo.note","version":"1.0.0","category":"office","name":{"zh":"笔记"}}',
    );
    yield* fs.writeFileString(english, "");
    const failure = yield* Effect.flip(submit("skill"));
    for (const part of [
      "market/listing.json",
      "name.en",
      "summary.zh",
      "summary.en",
      "market/about.en.md",
    ])
      assert.include(failure.message, part);
    assert.isUndefined(yield* Ref.get(request));
    yield* fs.remove(english);
    yield* Effect.flip(submit("skill", true));
    const approval = yield* Ref.get(request);
    assert.ok(approval?.inputRequests?.["community-publish"]);
    assert.strictEqual((yield* submit("skill", true, approval.requestState)).repoId, 33);
  }).pipe(
    Effect.provideService(
      Drivers.SourceControlDrivers,
      Drivers.fromInstances([
        {
          ...fakeSourceControlDriverInstance("github"),
          communityPublisher: {
            viewer: Effect.succeed({ login: "demo", id: 9 }),
            publish: ({ remove }) =>
              remove
                ? Effect.succeed({ repoId: 33, commit: "" })
                : Effect.die("unexpected publication"),
          },
        },
      ]),
    ),
    Effect.provide(
      ServerConfig.layerTest(import.meta.dirname, { prefix: "community-publish-" }).pipe(
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
  ),
);

const target = { item: "skill:note", version: "1", digest: "a".repeat(64) };
it.effect("persists disable decisions across process restarts, outages and older revisions", () =>
  Effect.gen(function* () {
    let rev = 2,
      down = false;
    const config = yield* ServerConfig.ServerConfig;
    const http = HttpClient.make((req) =>
      Effect.succeed(
        HttpClientResponse.fromWeb(
          req,
          down
            ? new Response(null, { status: 503 })
            : Response.json({
                revision: rev,
                entries: rev === 2 ? [{ ...target, action: "disable", reason: "paused" }] : [],
              }),
        ),
      ),
    );
    const check = Effect.gen(function* () {
      const service = yield* Policy.Runtime;
      assert.isDefined(service);
      const result = yield* service!.lookup(target, true);
      assert.strictEqual(result.online, !down && rev >= 2);
      assert.strictEqual(result.entry?.action, rev === 3 ? undefined : "disable");
      assert.isNull((yield* service!.lookup({ ...target, digest: "b".repeat(64) })).entry);
    }).pipe(
      Effect.provide(Policy.layer),
      Effect.provideService(ServerConfig.ServerConfig, config),
      Effect.provideService(HttpClient.HttpClient, http),
    );
    yield* check;
    down = true;
    yield* check;
    down = false;
    rev = 1;
    yield* check;
    rev = 3;
    yield* check;
  }).pipe(
    Effect.provide(
      ServerConfig.layerTest(import.meta.dirname, { prefix: "policy-tests-" }).pipe(
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
  ),
);

it.effect("deduplicates anonymous installs even when the count request fails", () =>
  Effect.gen(function* () {
    const sent = yield* Deferred.make<void>();
    let count = 0;
    const http = HttpClient.make((req) =>
      Effect.gen(function* () {
        count++;
        assert.isUndefined(req.headers.authorization);
        assert.isUndefined(req.headers.cookie);
        assert.strictEqual(req.method, "POST");
        if (req.body._tag === "Uint8Array")
          assert.strictEqual(new TextDecoder().decode(req.body.body), '{"id":"skill:note"}');
        yield* Deferred.succeed(sent, undefined);
        return HttpClientResponse.fromWeb(req, new Response(null, { status: 503 }));
      }),
    );
    const record = Effect.gen(function* () {
      const service = yield* Policy.Runtime;
      assert.isDefined(service);
      yield* Effect.all(
        [service!.recordDownload(target.item), service!.recordDownload(target.item)],
        { concurrency: 2 },
      );
      yield* Deferred.await(sent);
    }).pipe(Effect.provide(Policy.layer), Effect.provideService(HttpClient.HttpClient, http));
    yield* record;
    yield* record;
    assert.strictEqual(count, 1);
  }).pipe(
    Effect.provide(
      ServerConfig.layerTest(import.meta.dirname, { prefix: "download-tests-" }).pipe(
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
  ),
);

it.effect("shares a refresh between skills and plugins, retries offline and stops when empty", () =>
  Effect.gen(function* () {
    const requests = yield* Deferred.make<void>();
    const released = yield* Deferred.make<void>();
    let count = 0;
    const http = HttpClient.make((req) =>
      Effect.gen(function* () {
        count++;
        yield* Deferred.succeed(requests, undefined);
        yield* Deferred.await(released);
        return HttpClientResponse.fromWeb(req, new Response(null, { status: 503 }));
      }),
    );
    yield* Effect.gen(function* () {
      const service = (yield* Policy.Runtime)!;
      yield* service.setManaged("skill", true);
      yield* Deferred.await(requests);
      yield* service.setManaged("plugin", true);
      yield* service.snapshot(true).pipe(Effect.forkScoped);
      yield* TestClock.adjust(1);
      yield* Deferred.succeed(released, undefined);
      yield* TestClock.adjust(1);
      assert.strictEqual(count, 1);
      yield* service.setManaged("skill", false);
      yield* TestClock.adjust("1 minute");
      assert.strictEqual(count, 2);
      yield* service.setManaged("plugin", false);
      yield* TestClock.adjust("15 minutes");
      assert.strictEqual(count, 2);
    }).pipe(Effect.provide(Policy.layer), Effect.provideService(HttpClient.HttpClient, http));
  }).pipe(
    Effect.provide(
      ServerConfig.layerTest(import.meta.dirname, { prefix: "refresh-tests-" }).pipe(
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
  ),
);
