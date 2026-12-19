// Isolated process: make both lookups observable and keep every socket on loopback.
import * as NodeAssert from "node:assert/strict";
import * as NodeDns from "node:dns";
import * as NodeEvents from "node:events";
import * as NodeHttp from "node:http";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { leaseEgress, publishEgress } from "@t3tools/shared/VibeBossEgress";
import * as Effect from "effect/Effect";

const proxied = [];
const server = NodeHttp.createServer((request, response) => {
  proxied.push(request.url);
  response.end("ip=192.0.2.1\nloc=DE");
});
server.listen(0, "127.0.0.1");
await NodeEvents.once(server, "listening");
const url = "http://127.0.0.1:" + server.address().port;
const directLookups = [];
NodeDns.default.lookup = (host, options, done) => {
  directLookups.push([host, options.family]);
  queueMicrotask(() =>
    done(Object.assign(new Error("Unexpected direct probe"), { code: "ENOTFOUND" })),
  );
};
NodeOS.default.networkInterfaces = () => ({
  en0: [{ family: "IPv6", address: "2001:db8::1", internal: false }],
});
NodeModule.syncBuiltinESMExports();
const { configureEgressGuard, invalidateClaudeEgress } = await import("../ClaudeEgress.ts");
const { checkCodexClientEgress, checkCodexGenerationEgress } = await import("../CodexEgress.ts");

const settings = {
  ...DEFAULT_SERVER_SETTINGS,
  networkEgressMode: "direct",
  claudeEgressGuardEnabled: true,
  claudeEgressAllowedRegions: "DE",
};
const entered = Promise.withResolvers();
const resume = Promise.withResolvers();
const client = {
  request: (method) =>
    Effect.promise(async () => {
      NodeAssert.equal(method, "config/read");
      entered.resolve();
      await resume.promise;
      return { config: { openai_base_url: "http://model.invalid/v1" } };
    }),
};
const send = () =>
  Effect.runPromise(
    Effect.result(
      Effect.scoped(
        Effect.gen(function* () {
          const route = yield* leaseEgress;
          if (process.argv[2] === "client") yield* checkCodexClientEgress(client, ".", route);
          else
            yield* checkCodexGenerationEgress({ cwd: "." }, route, false, {
              withClient: (_, read) => read(client),
            });
        }),
      ),
    ),
  );
try {
  publishEgress({ source: "direct", http: null, https: null, version: "d", sameRoute: () => true });
  await Effect.runPromise(configureEgressGuard(settings));
  const pending = send();
  await entered.promise;
  await Effect.runPromise(
    configureEgressGuard({ ...settings, networkEgressMode: "proxy", networkEgressProxyUrl: url }),
  );
  publishEgress({ source: "custom", http: url, https: url, version: "p", sameRoute: () => true });
  invalidateClaudeEgress();
  resume.resolve();
  const result = await pending;
  NodeAssert.deepEqual(directLookups, []);
  NodeAssert.deepEqual(proxied, []);
  NodeAssert.equal(result._tag, "Failure");
  NodeAssert.match(result.failure.detail, /探测期间出口已切换，请重发/);
  NodeAssert.equal((await send())._tag, "Success");
  NodeAssert.deepEqual(directLookups, []);
  NodeAssert.deepEqual(proxied, ["http://model.invalid/cdn-cgi/trace"]);
} finally {
  invalidateClaudeEgress();
  server.closeAllConnections();
  server.close();
}
