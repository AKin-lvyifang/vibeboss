// Runs in the Electron backend runtime with a real forwarder and a loopback-only upstream.
import * as NodeAssert from "node:assert/strict";
import * as NodeEvents from "node:events";
import * as NodeHttp from "node:http";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { FetchHttpClient } from "effect/http";
import { invalidateClaudeEgress } from "../ClaudeEgress.ts";
import { applyEgressSettings } from "../EgressSettingsListener.ts";
import { checkCodexClientEgress, checkCodexGenerationEgress } from "../CodexEgress.ts";
import { prepareRoute, start } from "../NetworkEgress.ts";
import * as DesktopTelemetryReceiver from "../../resourceTelemetry/DesktopTelemetryReceiver.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { TEXT_GENERATOR_DRIVERS } from "../../textGeneration/textGeneratorDrivers.ts";

NodeAssert.ok(process.versions.electron);
const seen = [];
async function listen(label) {
  const server = NodeHttp.createServer((req, res) => {
    seen.push([label, req.method, req.url]);
    if (req.method === "POST") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ choices: [{ message: { content: "fixture title" } }] }));
    } else res.end("ip=192.0.2.1\nloc=DE\n");
  });
  server.listen(0, "127.0.0.1");
  await NodeEvents.once(server, "listening");
  return server;
}
const globalProxy = await listen("global");
const pinnedProxy = await listen("pinned");
const proxy = "http://127.0.0.1:" + globalProxy.address().port;
const target = "http://127.0.0.2:" + globalProxy.address().port;
const settings = {
  ...DEFAULT_SERVER_SETTINGS,
  networkEgressMode: "proxy",
  networkEgressProxyUrl: proxy,
  claudeEgressGuardEnabled: true,
  claudeEgressAllowedRegions: "DE",
};
const pac = `function FindProxyForURL(url) {
  return url.includes("/split/") ? "PROXY 127.0.0.1:1" : "PROXY 127.0.0.1:${pinnedProxy.address().port}";
}`;
const prepared = await prepareRoute({ source: "pac", http: null, https: null, pac }, "electron");
const client = (prefix) => ({
  request: () =>
    Effect.succeed({
      config: {
        model_provider: "fixture",
        model_providers: { fixture: { base_url: target + prefix } },
      },
    }),
});
try {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* start();
        NodeAssert.match(
          yield* Effect.promise(async () => (await fetch(target + "/global")).text()),
          /loc=DE/,
        );
        const title = yield* TEXT_GENERATOR_DRIVERS.openaiCompatible
          .generate({ label: "fixture", baseUrl: target + "/v1" }, "fixture", "title")
          .pipe(Effect.provide(FetchHttpClient.layer));
        NodeAssert.equal(title, "fixture title");
        // The proxy setting changed but resolves to the same route. Checks must resume.
        yield* applyEgressSettings({ ...settings, networkEgressProxyUrl: " " + proxy + " " });
        NodeAssert.ok(
          yield* Effect.isFailure(checkCodexClientEgress(client("/split/v1"), ".", prepared.route)),
        );
        yield* checkCodexClientEgress(client("/chat/v1"), ".", prepared.route);
        // A distinct model path forces a fresh probe for text generation.
        yield* checkCodexGenerationEgress({ cwd: "." }, prepared.route, false, {
          withClient: (_input, run) => run(client("/text/v1")),
        });
      }),
    ).pipe(
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          ServerSettings.layerTest(settings),
          DesktopTelemetryReceiver.layerTest({}),
        ),
      ),
    ),
  );
  NodeAssert.deepEqual(seen, [
    ["global", "GET", target + "/global"],
    ["global", "POST", target + "/v1/chat/completions"],
    ["pinned", "GET", target + "/cdn-cgi/trace"],
    ["pinned", "GET", target + "/cdn-cgi/trace"],
  ]);
} finally {
  invalidateClaudeEgress();
  prepared.release();
  await Promise.all(
    [globalProxy, pinnedProxy].map((server) => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    }),
  );
}
