import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { fakeSourceControlDriverInstance } from "@t3tools/source-control-testing/fakeSourceControlDriver";
import * as McpSchema from "effect/ai/McpSchema";
import * as Deferred from "effect/Deferred";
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
