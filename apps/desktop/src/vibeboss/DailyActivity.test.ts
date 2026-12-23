// oxlint-disable-next-line effecttsgo/node-builtin-import -- Capture the actual HTTP request over an isolated loopback connection.
import * as NodeHttp from "node:http";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { beijingActivityDay, DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { dailyActivityPath } from "@t3tools/shared/VibeBossTunnelProof";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";
import { HttpClient, HttpClientRequest, HttpClientError, HttpClientResponse } from "effect/http";
import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopManagedPolicy from "../app/DesktopManagedPolicy.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import * as DailyActivity from "./DailyActivity.ts";

function desktop(baseDir: string, http: HttpClient.HttpClient, mode = "installed") {
  const environment = DesktopEnvironment.layer({
    dirname: "/repo/apps/desktop/src",
    homeDirectory: baseDir,
    platform: "darwin",
    processArch: "arm64",
    appVersion: "0.1.102",
    appPath: "/repo",
    isPackaged: mode !== "development",
    resourcesPath: "/missing",
    runningUnderArm64Translation: false,
  }).pipe(Layer.provide(DesktopConfig.layerTest({ T3CODE_HOME: baseDir })));
  return DailyActivity.layer.pipe(
    Layer.provideMerge(DesktopClientSettings.layer),
    Layer.provideMerge(environment),
    Layer.provide(
      DesktopManagedPolicy.layerTest(
        mode === "managed"
          ? { schemaVersion: 1, organization: "Example", limits: { telemetry: false } }
          : undefined,
      ),
    ),
    Layer.provide(Layer.succeed(HostProcess.Environment, mode === "ci" ? { CI: "true" } : {})),
    Layer.provide(Layer.succeed(HttpClient.HttpClient, http)),
    Layer.provide(NodeCrypto.layer),
  );
}

it.live(
  "sends only the five fields on focus, use, late sign-in and a managed phone connection",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped();
      const day = beijingActivityDay(yield* Clock.currentTimeMillis);
      const reports = yield* Queue.unbounded<{
        body: Record<string, unknown>;
        auth: string | undefined;
        proof: string | undefined;
      }>();
      let used = false;
      let phone = false;
      const listener = NodeHttp.createServer((req, res) => {
        res.setHeader("content-type", "application/json");
        if (req.url === dailyActivityPath && req.headers["x-vibeboss-local"]) {
          res.end(JSON.stringify({ day, used, phone }));
          return;
        }
        let raw = "";
        req.setEncoding("utf8");
        req.on("data", (chunk: string) => {
          raw += chunk;
        });
        req.on("end", () => {
          if (req.method !== "POST" || req.url !== "/api/vb/active") {
            res.writeHead(400).end();
            return;
          }
          const auth = req.headers.authorization;
          Queue.offerUnsafe(reports, {
            body: JSON.parse(raw),
            auth,
            proof: req.headers["x-vibeboss-proof"]?.toString(),
          });
          res.end(JSON.stringify({ day, authenticated: !!auth }));
        });
      });
      yield* Effect.acquireRelease(
        Effect.promise(
          () => new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve)),
        ),
        () =>
          Effect.promise(
            () =>
              new Promise<void>((resolve) => {
                listener.close(() => resolve());
                listener.closeAllConnections();
              }),
          ),
      );
      const address = listener.address();
      if (!address || typeof address === "string") return yield* Effect.die("missing fixture port");
      const local = new URL("http://127.0.0.1:" + address.port);
      const client = HttpClient.mapRequest(yield* HttpClient.HttpClient, (request) =>
        HttpClientRequest.setUrl(request, new URL(new URL(request.url).pathname, local)),
      );
      yield* Effect.gen(function* () {
        const activity = yield* DailyActivity.DailyActivity;
        activity.focus();
        const first = yield* Queue.take(reports);
        const id = first.body.installId;
        assert.match(
          String(id),
          /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
        );
        const base = {
          installId: id,
          version: "0.1.102",
          platform: "mac",
          used: false,
          phone: false,
        };
        assert.deepEqual(first, { body: base, auth: undefined, proof: undefined });
        activity.focus();
        activity.focus();
        used = true;
        activity.backendChanged("primary", local, "test-secret");
        assert.deepEqual(yield* Queue.take(reports), {
          body: { ...base, used: true },
          auth: undefined,
          proof: undefined,
        });
        activity.sessionChanged("test-session");
        const auth = "Bearer test-session";
        assert.deepEqual(yield* Queue.take(reports), {
          body: { ...base, used: true },
          auth,
          proof: undefined,
        });
        phone = true;
        activity.backendChanged("primary", local, "test-secret");
        assert.deepEqual(yield* Queue.take(reports), {
          body: { ...base, used: true, phone: true },
          auth,
          proof: undefined,
        });
        yield* activity.configure(false);
        activity.focus();
        assert.equal(yield* Queue.size(reports), 0);
      }).pipe(Effect.provide(desktop(dir, client)));
    }).pipe(
      Effect.provide(Layer.mergeAll(NodeHttpClient.layerUndici, NodeServices.layer)),
      Effect.scoped,
    ),
);

it.effect(
  "never contacts the backend or service if opted out, unreadable, managed, dev or CI",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      let requests = 0;
      const client = HttpClient.make(() =>
        Effect.sync(() => {
          requests++;
        }).pipe(Effect.andThen(Effect.never)),
      );
      for (const mode of ["disabled", "unreadable", "managed", "development", "ci"]) {
        const dir = yield* fs.makeTempDirectoryScoped();
        if (mode === "disabled" || mode === "unreadable") {
          yield* fs.makeDirectory(dir + "/userdata", { recursive: true });
          yield* fs.writeFileString(
            dir + "/userdata/client-settings.json",
            mode === "disabled"
              ? JSON.stringify({ ...DEFAULT_CLIENT_SETTINGS, dailyActivityEnabled: false })
              : "{",
          );
        }
        yield* Effect.gen(function* () {
          const activity = yield* DailyActivity.DailyActivity;
          activity.backendChanged("primary", new URL("http://127.0.0.1:3773"), "test-secret");
          activity.focus();
          activity.sessionChanged("test-session");
          yield* TestClock.adjust("1 minute");
          assert.equal(requests, 0, mode);
          assert.isFalse(yield* fs.exists(dir + "/userdata/vibeboss-daily-activity.json"));
        }).pipe(Effect.provide(desktop(dir, client, mode)), Effect.scoped);
      }
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("waits for a new signal after failure and stops sending after an anonymous success", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    const attempts = yield* Queue.unbounded<string | undefined>();
    let status = 0;
    const http = HttpClient.make((request) =>
      Effect.gen(function* () {
        yield* Queue.offer(attempts, request.headers.authorization);
        if (!status)
          return yield* new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request }),
          });
        return HttpClientResponse.fromWeb(
          request,
          Response.json(
            {
              day: beijingActivityDay(yield* Clock.currentTimeMillis),
              authenticated: false,
            },
            { status },
          ),
        );
      }),
    );
    yield* Effect.gen(function* () {
      const activity = yield* DailyActivity.DailyActivity;
      activity.sessionChanged("restored-session");
      for (const code of [0, 500, 429, 401, 200]) {
        status = code;
        activity.focus();
        assert.equal(yield* Queue.take(attempts), "Bearer restored-session");
        yield* TestClock.adjust("1 minute");
        assert.equal(yield* Queue.size(attempts), 0);
      }
      activity.focus();
      yield* TestClock.adjust("1 minute");
      assert.equal(yield* Queue.size(attempts), 0);
      activity.sessionChanged("new-session");
      assert.equal(yield* Queue.take(attempts), "Bearer new-session");
    }).pipe(Effect.provide(desktop(dir, http)));
  }).pipe(Effect.provide(NodeServices.layer)),
);

const primary = new URL("http://127.0.0.1:3773");
const wsl = new URL("http://172.27.224.12:3774");
const backendFixture = Effect.gen(function* () {
  const reports = yield* Queue.unbounded<{ used: boolean; phone: boolean }>();
  const pending = new Map<string, { used: boolean; phone: boolean }>();
  const reads = new Map<string, number>();
  const failures = new Set<string>();
  let status = 200;
  const http = HttpClient.make((request) =>
    Effect.gen(function* () {
      const url = new URL(request.url);
      const day = beijingActivityDay(yield* Clock.currentTimeMillis);
      if (url.pathname === dailyActivityPath) {
        reads.set(url.origin, (reads.get(url.origin) ?? 0) + 1);
        if (failures.delete(url.origin))
          return HttpClientResponse.fromWeb(request, new Response(null, { status: 500 }));
        const flags = pending.get(url.origin) ?? { used: false, phone: false };
        pending.delete(url.origin);
        return HttpClientResponse.fromWeb(request, Response.json({ day, ...flags }));
      }
      if (request.body._tag !== "Uint8Array") return yield* Effect.die("expected JSON");
      const { used, phone } = JSON.parse(new TextDecoder().decode(request.body.body));
      yield* Queue.offer(reports, { used, phone });
      return HttpClientResponse.fromWeb(
        request,
        Response.json({ day, authenticated: false }, { status }),
      );
    }),
  );
  return {
    http,
    reports,
    reads,
    pending,
    failures,
    respondWith: (code: number) => {
      status = code;
    },
  };
});

it.effect("retries a failed mobile report on another send or connection, never on idle reads", () =>
  Effect.gen(function* () {
    const dir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
    const fixture = yield* backendFixture;
    const { reports, reads, pending } = fixture;
    yield* Effect.gen(function* () {
      const activity = yield* DailyActivity.DailyActivity;
      fixture.respondWith(500);
      pending.set(primary.origin, { used: true, phone: true });
      activity.backendChanged("primary", primary, "secret");
      activity.backendChanged("wsl", wsl, "secret");
      assert.deepEqual(yield* Queue.take(reports), { used: true, phone: true });
      yield* TestClock.adjust("1 minute");
      for (const url of [primary, wsl]) assert.isAtLeast(reads.get(url.origin) ?? 0, 4);
      assert.equal(yield* Queue.size(reports), 0);
      pending.set(wsl.origin, { used: true, phone: false });
      yield* TestClock.adjust("15 seconds");
      assert.deepEqual(yield* Queue.take(reports), { used: true, phone: true });
      fixture.respondWith(200);
      pending.set(primary.origin, { used: false, phone: true });
      yield* TestClock.adjust("15 seconds");
      assert.deepEqual(yield* Queue.take(reports), { used: true, phone: true });
      pending.set(wsl.origin, { used: true, phone: true });
      activity.focus();
      yield* TestClock.adjust("1 minute");
      assert.equal(yield* Queue.size(reports), 0);
    }).pipe(Effect.provide(desktop(dir, fixture.http)));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("clears opted-out activity independently for each backend even after a failed read", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    const { http, reports, reads, pending, failures } = yield* backendFixture;
    yield* Effect.gen(function* () {
      const activity = yield* DailyActivity.DailyActivity;
      activity.backendChanged("primary", primary, "secret");
      yield* activity.configure(false);
      activity.backendChanged("wsl", wsl, "secret");
      reads.clear();
      for (const url of [primary, wsl]) pending.set(url.origin, { used: true, phone: true });
      failures.add(wsl.origin);
      yield* TestClock.adjust("1 minute");
      assert.equal(reads.size, 0);
      yield* activity.configure(true);
      yield* TestClock.adjust("30 seconds");
      assert.equal(pending.size, 0);
      assert.equal(yield* Queue.size(reports), 0);
      activity.focus();
      assert.deepEqual(yield* Queue.take(reports), { used: false, phone: false });
      pending.set(wsl.origin, { used: true, phone: false });
      yield* TestClock.adjust("15 seconds");
      assert.deepEqual(yield* Queue.take(reports), { used: true, phone: false });
      yield* activity.configure(false);
      pending.set(primary.origin, { used: false, phone: true });
      yield* activity.configure(true);
      yield* TestClock.adjust("15 seconds");
      assert.equal(yield* Queue.size(reports), 0);
      pending.set(primary.origin, { used: false, phone: true });
      yield* TestClock.adjust("15 seconds");
      assert.deepEqual(yield* Queue.take(reports), { used: true, phone: true });
    }).pipe(Effect.provide(desktop(dir, http)));
  }).pipe(Effect.provide(NodeServices.layer)),
);
