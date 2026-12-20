// oxlint-disable effecttsgo/node-builtin-import -- integration fixtures exercise the native HTTP and CONNECT interfaces.
import * as NodeFSP from "node:fs/promises";
import * as NodeHttps from "node:https";
import * as NodeTls from "node:tls";
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import * as NodeEvents from "node:events";
import { describe, expect, it } from "@effect/vitest";
import { afterAll, vi } from "vite-plus/test";
import * as PacForwarder from "./PacForwarder.ts";

import { startPacForwarder, pacRoutes } from "./PacForwarder.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { FetchHttpClient, HttpClient } from "effect/http";
import * as Layer from "effect/Layer";
import * as Effect from "effect/Effect";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as DesktopTelemetryReceiver from "../resourceTelemetry/DesktopTelemetryReceiver.ts";
import * as ServerSettings from "../serverSettings.ts";
import { applyEgressSettings } from "./EgressSettingsListener.ts";
import { readSystemPac } from "./SystemPac.ts";
import { prepareRoute, selectEgress, start } from "./NetworkEgress.ts";
import { agentEnvironment, currentEgress } from "@t3tools/shared/VibeBossEgress";
import { makeClaudeEgressGuard } from "./ClaudeEgress.ts";
import { checkRoutes, parseScutilPac, type Fetcher } from "./EgressRoute.ts";

// The backend captures inherited variables at module load. Only this test worker is configured.
vi.hoisted(() => {
  for (const key of ["HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy"])
    vi.stubEnv(key, "http://127.0.0.1:8118");
});
afterAll(() => vi.unstubAllEnvs());

async function listen(server: NodeNet.Server) {
  server.listen(0, "127.0.0.1");
  await NodeEvents.EventEmitter.once(server, "listening");
  return (server.address() as NodeNet.AddressInfo).port;
}

function request(proxy: string, url: string) {
  return new Promise<{ status?: number | undefined; text: string }>((resolve, reject) => {
    const req = NodeHttp.get(
      { hostname: "127.0.0.1", port: new URL(proxy).port, path: url, agent: false },
      (res) => {
        let text = "";
        res.setEncoding("utf8").on("data", (chunk) => {
          text += chunk;
        });
        res.on("end", () => resolve({ status: res.statusCode, text })).on("error", reject);
      },
    );
    req.on("error", reject);
  });
}

describe("system egress selection", () => {
  const system = { networkEgressMode: "system", networkEgressProxyUrl: "" } as const;
  const proxy = "http://127.0.0.1:8118";
  const unreachable = async (): Promise<never> => {
    throw new Error("lower priority source accessed");
  };
  it("selects inherited and manual local proxies without waiting for PAC discovery", async () => {
    const readSystem = vi.fn(unreachable);
    for (const env of [{ https_proxy: proxy }, { ALL_PROXY: proxy }]) {
      const result = await selectEgress(system, env, readSystem, unreachable);
      expect(result).toMatchObject({ source: "environment", http: proxy, https: proxy, pac: null });
      let starts = 0;
      const ready = await prepareRoute(result, "test", async () => {
        starts++;
        throw new Error("unexpected PAC listener");
      });
      expect(ready.route.https).toBe(proxy);
      expect(starts).toBe(0);
      expect(ready.route.readAntigravityEchoProxy).toBeTypeOf("function");
    }
    expect(readSystem).not.toHaveBeenCalled();
    const manual = await selectEgress(
      system,
      {},
      async () =>
        "HTTPEnable : 1\nHTTPProxy : 127.0.0.1\nHTTPPort : 8118\nProxyAutoConfigEnable : 1\nProxyAutoConfigURLString : http://127.0.0.1/proxy.pac",
      unreachable,
    );
    expect(manual).toMatchObject({ source: "manual", https: proxy, pac: null });
    expect(manual.readAntigravityEchoProxy).toBeTypeOf("function");
    const remote = await selectEgress(
      { networkEgressMode: "proxy", networkEgressProxyUrl: "http://remote.invalid:8080" },
      {},
      readSystem,
    );
    expect(remote.readAntigravityEchoProxy).toBeUndefined();
    expect(readSystem).not.toHaveBeenCalled();
    const windows = await selectEgress(
      { networkEgressMode: "proxy", networkEgressProxyUrl: "http://127.0.0.1:7897" },
      {},
      readSystem,
      unreachable,
      false,
    );
    await expect(
      windows.readAntigravityEchoProxy?.("https://cloudcode-pa.googleapis.com"),
    ).resolves.toBe("http://127.0.0.1:7897");
  });

  it.effect(
    "judges Google's exit through its measured upstream and refreshes it before using a cached pass",
    () =>
      Effect.gen(function* () {
        const google = "https://cloudcode-pa.googleapis.com/";
        const echo = "https://www.cloudflare.com/cdn-cgi/trace";
        const pacUrl = "http://pac.invalid/rules.pac";
        let rule = '"PROXY de.invalid:80"';
        let status = 200;
        let systemProxy = "ProxyAutoConfigEnable : 1\nProxyAutoConfigURLString : " + pacUrl;
        const local = NodeHttp.createServer((request, response) => {
          if (request.url !== pacUrl) return response.writeHead(404).end();
          response.writeHead(status).end(`function FindProxyForURL(url) {
        return url === "${google}" ? ${rule} : "PROXY other.invalid:80";
      }`);
        });
        const port = yield* Effect.acquireRelease(
          Effect.promise(() => listen(local)),
          () => Effect.promise(() => new Promise<void>((done) => local.close(() => done()))),
        );
        const localProxy = "http://127.0.0.1:" + port;
        const selected = yield* Effect.promise(() =>
          selectEgress(
            { networkEgressMode: "proxy", networkEgressProxyUrl: localProxy },
            {},
            async () => systemProxy,
          ),
        );
        const { route } = yield* Effect.promise(() => prepareRoute(selected, "local", unreachable));
        expect(route.pacScript).toBeUndefined();
        expect(route.https).toBe(localProxy);
        const calls: Array<[string, string | undefined]> = [];
        let localRegion = "HK";
        let firstUpstreamRegion = "DE";
        const fetcher: Fetcher = (url, _timeout, via) => {
          calls.push([url, via]);
          const region =
            via === localProxy
              ? localRegion
              : via === "http://de.invalid:80"
                ? firstUpstreamRegion
                : new URL(via ?? localProxy).hostname.split(".")[0]!.toUpperCase();
          return Effect.succeed({
            status: url === google ? 404 : 200,
            text: "ip=192.0.2.1\nloc=" + region,
          });
        };
        const guard = makeClaudeEgressGuard(fetcher);
        yield* guard.configure({
          ...DEFAULT_SERVER_SETTINGS,
          claudeEgressGuardEnabled: true,
          claudeEgressAllowedRegions: "",
        });
        const blocked = () => Effect.isFailure(guard.ensureService("antigravity", google, route));
        expect(yield* blocked()).toBe(false);
        expect(yield* blocked()).toBe(false);
        expect(calls.splice(0)).toEqual([
          [google, localProxy],
          [echo, "http://de.invalid:80"],
        ]);

        const checkPage = () =>
          checkRoutes({
            fetcher,
            proxy: { address: new URL(localProxy).host, local: true },
            system: { pacUrl: parseScutilPac(systemProxy).url, dnsServers: [] },
            route,
          });
        const routes = yield* checkPage();
        expect(routes[2]?.exit).toMatchObject({ status: "ok", data: { loc: "DE" } });
        expect(routes[2]?.dns).toMatchObject({ status: "skipped" });
        expect(calls.filter(([, via]) => via !== undefined)).toEqual([
          [echo, "http://de.invalid:80"],
        ]);
        calls.length = 0;

        firstUpstreamRegion = "HK";
        for (const region of ["hk", "de", "cn"]) {
          rule = JSON.stringify("PROXY " + region + ".invalid:80");
          expect(yield* blocked()).toBe(true);
          expect(calls.splice(0)).toEqual([
            [google, localProxy],
            [echo, "http://" + region + ".invalid:80"],
          ]);
        }
        for (rule of [
          '"DIRECT"',
          '"PROXY de.invalid:80; DIRECT"',
          '"PROXY [::1]:80"',
          'dnsResolve("example.invalid")',
        ]) {
          expect(yield* blocked()).toBe(true);
        }
        rule = '"PROXY de.invalid:80"';
        firstUpstreamRegion = "DE";
        systemProxy = `<dictionary> {
          ProxyAutoConfigEnable : 1
          __SCOPED__ : <dictionary> {
            en0 : <dictionary> {
              ProxyAutoConfigEnable : 0
              ProxyAutoConfigURLString : ${pacUrl}
            }
          }
        }`;
        expect(yield* blocked()).toBe(true);
        expect(calls).toEqual([]);
        const scopedSettings = (fields: string) => `<dictionary> {
          __SCOPED__ : <dictionary> {
            en0 : <dictionary> {
              ${fields}
            }
          }
        }`;
        localRegion = "DE";
        firstUpstreamRegion = "HK";
        systemProxy = scopedSettings(
          "ProxyAutoConfigEnable : 1\nProxyAutoConfigURLString : " + pacUrl,
        );
        expect(yield* blocked()).toBe(true);
        expect(calls.splice(0)).toEqual([
          [google, localProxy],
          [echo, "http://de.invalid:80"],
        ]);
        const scoped = yield* checkPage();
        expect(scoped[2]?.exit).toMatchObject({ status: "ok", data: { loc: "HK" } });
        calls.length = 0;
        for (const fields of ["ProxyAutoDiscoveryEnable : 1", "ProxyAutoConfigEnable : 1"]) {
          systemProxy = scopedSettings(fields);
          expect(yield* blocked()).toBe(true);
          expect(calls).toEqual([]);
          expect((yield* checkPage())[2]?.exit).toEqual({
            status: "skipped",
            reason: "route_differs",
          });
          calls.length = 0;
        }
        systemProxy = "ProxyAutoConfigEnable : 1\nProxyAutoConfigURLString : " + pacUrl;
        status = 503;
        expect(yield* blocked()).toBe(true);
        expect(calls).toEqual([]);

        const unavailable = yield* checkPage();
        expect(unavailable[2]?.exit).toEqual({ status: "skipped", reason: "route_differs" });
        expect(calls.some(([url]) => url === echo)).toBe(false);
        calls.length = 0;
        for (systemProxy of [
          "",
          "<dictionary> {\nProxyAutoConfigEnable : 1\n}",
          "<dictionary> {\nProxyAutoDiscoveryEnable : 1\n}",
        ]) {
          expect(yield* blocked()).toBe(true);
        }
        expect(calls).toEqual([]);

        systemProxy = "<dictionary> {\nProxyAutoConfigEnable : 0\n}";
        for (localRegion of ["HK", "CN", "DE"]) {
          expect(yield* blocked()).toBe(localRegion !== "DE");
          expect(calls.splice(0)).toEqual([
            [google, localProxy],
            [echo, localProxy],
          ]);
        }
        const withoutPac = yield* checkPage();
        expect(withoutPac[2]?.exit).toMatchObject({ status: "ok", data: { loc: "DE" } });
        expect(withoutPac[2]?.dns.status).toBe("skipped");
        expect(calls.filter(([, via]) => via !== undefined)).toEqual([[echo, localProxy]]);
      }).pipe(Effect.scoped),
  );
  it("starts the system forwarder with a scoped-only PAC and blocks discovery without a URL", async () => {
    const script = 'function FindProxyForURL(){return "DIRECT";}';
    const target = NodeHttp.createServer((req, res) =>
      res.end(req.url === "/proxy.pac" ? script : "ok"),
    );
    const port = await listen(target);
    try {
      const selected = await selectEgress(
        system,
        {},
        async () => `<dictionary> {
          __SCOPED__ : <dictionary> {
            en0 : <dictionary> {
              ProxyAutoConfigEnable : 1
              ProxyAutoConfigURLString : http://localhost:${port}/proxy.pac
            }
          }
        }`,
      );
      const ready = await prepareRoute(selected, "pac-only");
      try {
        expect(ready.route.source).toBe("pac");
        const env = agentEnvironment({}, ready.route);
        expect(env.HTTPS_PROXY).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/u);
        expect((await request(env.HTTP_PROXY!, "http://127.0.0.1:" + port + "/target")).text).toBe(
          "ok",
        );
      } finally {
        ready.release?.();
      }
      await expect(readSystemPac("http://192.0.2.1/pac")).rejects.toThrow("intranet");
      await expect(
        selectEgress(
          system,
          {},
          async () => `<dictionary> {
        __SCOPED__ : <dictionary> {
          en0 : <dictionary> {
            ProxyAutoDiscoveryEnable : 1
          }
        }
      }`,
        ),
      ).rejects.toThrow("System PAC URL unavailable");
    } finally {
      target.close();
    }
  });

  it("refuses an empty custom address and an unreadable system PAC", async () => {
    await expect(
      selectEgress({ ...system, networkEgressMode: "proxy" }, {}, unreachable),
    ).rejects.toThrow("proxy address");
    await expect(
      selectEgress(
        system,
        {},
        async () =>
          "ProxyAutoConfigEnable : 1\nProxyAutoConfigURLString : http://127.0.0.1/proxy.pac",
        unreachable,
      ),
    ).rejects.toThrow();
  });
  it("replaces only proxy variables after thread and instance settings are merged", () => {
    const route = {
      source: "custom",
      http: proxy,
      https: proxy,
      version: "1",
      sameRoute: () => true,
    } as const;
    const base = {
      PATH: "bin",
      HTTP_PROXY: "stale",
      All_Proxy: "stale",
      NO_PROXY: ".example.test",
    };
    expect(agentEnvironment(base, route)).toMatchObject({
      PATH: "bin",
      HTTPS_PROXY: proxy,
      http_proxy: proxy,
      NO_PROXY: "localhost,127.0.0.1,::1",
    });
    expect(agentEnvironment(base, { ...route, source: "direct", http: null, https: null })).toEqual(
      { PATH: "bin" },
    );
  });
});

it.effect(
  "sends backend fetch and the desktop route to the saved proxy before the settings call returns",
  () =>
    Effect.gen(function* () {
      const starts = vi.spyOn(PacForwarder, "startPacForwarder");
      const a = NodeHttp.createServer((_req, res) => res.end("first"));
      const b = NodeHttp.createServer((_req, res) => res.end("second"));
      const proxyA = "http://127.0.0.1:" + (yield* Effect.promise(() => listen(a)));
      const proxyB = "http://127.0.0.1:" + (yield* Effect.promise(() => listen(b)));
      const seen: (string | null)[] = [];
      const settings = {
        ...DEFAULT_SERVER_SETTINGS,
        networkEgressMode: "proxy" as const,
        networkEgressProxyUrl: proxyA,
        claudeEgressGuardEnabled: false,
      };
      const read = HttpClient.get("http://127.0.0.2:31873/test").pipe(
        Effect.flatMap((response) => response.text),
        Effect.provide(FetchHttpClient.layer),
      );
      try {
        yield* Effect.gen(function* () {
          yield* start();
          expect(currentEgress()).toMatchObject({
            source: "environment",
            https: "http://127.0.0.1:8118",
          });
          yield* applyEgressSettings(settings);
          expect(yield* read).toBe("first");
          yield* applyEgressSettings({ ...settings, networkEgressProxyUrl: proxyB });
          expect(yield* read).toBe("second");
          expect(seen).toEqual(["http://127.0.0.1:8118", proxyA, proxyB]);
          expect(starts).not.toHaveBeenCalled();
        }).pipe(
          Effect.scoped,
          Effect.provide(
            Layer.mergeAll(
              NodeServices.layer,
              NodeCrypto.layer,
              ServerSettings.ServerSettingsService.layerTest({
                ...settings,
                networkEgressMode: "system",
              }),
              DesktopTelemetryReceiver.layerTest({
                setNetworkEgress: (_http, https) =>
                  Effect.sync(() => {
                    seen.push(https);
                  }),
              }),
            ),
          ),
        );
      } finally {
        starts.mockRestore();
        a.close();
        b.close();
      }
    }),
);

describe("PAC listener on loopback", () => {
  it("orders DIRECT lookups IPv4 first and falls back to IPv6 without resolving proxy destinations", async () => {
    const target = NodeHttp.createServer((_req, res) => res.end("ipv6"));
    target.listen(0, "::1");
    await NodeEvents.EventEmitter.once(target, "listening");
    const port = (target.address() as NodeNet.AddressInfo).port;
    const upstream = NodeHttp.createServer((_req, res) => res.end("proxy"));
    const upstreamPort = await listen(upstream);
    const lookups: string[] = [];
    const pac = await startPacForwarder(
      `function FindProxyForURL(url,host){return host === "via.invalid" ? "PROXY 127.0.0.1:${upstreamPort}" : "DIRECT";}`,
      (hostname, options, done) => {
        lookups.push(hostname + " " + options.order + " " + options.all);
        const addresses = [{ address: "::1", family: 6 }];
        if (hostname === "dual.invalid") addresses.unshift({ address: "127.0.0.1", family: 4 });
        queueMicrotask(() => done(null, addresses));
      },
    );
    try {
      expect((await request(pac.url, "http://via.invalid/")).text).toBe("proxy");
      for (const host of ["dual.invalid", "only6.invalid", "[::1]"]) {
        expect((await request(pac.url, "http://" + host + ":" + port + "/")).text).toBe("ipv6");
      }
      expect(lookups).toEqual(["dual.invalid ipv4first true", "only6.invalid ipv4first true"]);
    } finally {
      pac.release();
      target.close();
      upstream.close();
    }
  });
  it("forwards HTTP through the first available proxy and preserves an old listener while leased", async () => {
    const seen: string[] = [];
    const upstream = NodeHttp.createServer((req, res) => {
      seen.push(req.url!);
      res.end("upstream");
    });
    const port = await listen(upstream);
    const target = NodeHttp.createServer((_req, res) => res.end("target"));
    const targetPort = await listen(target);
    const url = "http://127.0.0.1:" + targetPort + "/sample";
    const pac = await startPacForwarder(
      'function FindProxyForURL(url) { return url.endsWith("/direct") ? "DIRECT" : "PROXY 127.0.0.1:1; PROXY 127.0.0.1:' +
        port +
        '"; }',
    );
    const release = pac.retain();
    pac.release();
    try {
      expect(await request(pac.url, url)).toEqual({ status: 200, text: "upstream" });
      expect(seen).toEqual([url]);
      expect(await request(pac.url, url + "/direct")).toEqual({ status: 200, text: "target" });
    } finally {
      release();
      upstream.close();
      target.close();
    }
    await expect(request(pac.url, url)).rejects.toThrow();
  });

  it("stops on an explicit CONNECT refusal even when the PAC lists another reachable route", async () => {
    const deny = NodeHttp.createServer();
    deny.on("connect", (_req, socket) => socket.end("HTTP/1.1 403 Forbidden\r\n\r\n"));
    let nextHits = 0;
    const target = NodeNet.createServer((socket) => {
      nextHits++;
      socket.end();
    });
    const denyPort = await listen(deny);
    const targetPort = await listen(target);
    const pac = await startPacForwarder(
      'function FindProxyForURL(){return "PROXY 127.0.0.1:' + denyPort + '; DIRECT";}',
    );
    const socket = NodeNet.connect(Number(new URL(pac.url).port), "127.0.0.1");
    try {
      socket.write("CONNECT 127.0.0.1:" + targetPort + " HTTP/1.1\r\nHost: localhost\r\n\r\n");
      expect(String((await NodeEvents.EventEmitter.once(socket, "data"))[0])).toContain(
        "502 Upstream rejected CONNECT",
      );
      expect(nextHits).toBe(0);
    } finally {
      socket.destroy();
      pac.release();
      deny.close();
      target.close();
    }
  });

  it("tunnels CONNECT bytes through the chosen HTTP upstream", async () => {
    const remote = NodeHttp.createServer();
    remote.on("connect", (_req, socket) => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      socket.once("data", (bytes) => socket.end(bytes));
    });
    const port = await listen(remote);
    const pac = await startPacForwarder(
      'function FindProxyForURL(){return "PROXY 127.0.0.1:' + port + '";}',
    );
    const socket = NodeNet.connect(Number(new URL(pac.url).port), "127.0.0.1");
    try {
      socket.write("CONNECT 127.0.0.1:443 HTTP/1.1\r\nHost: 127.0.0.1:443\r\n\r\n");
      expect(String((await NodeEvents.EventEmitter.once(socket, "data"))[0])).toContain(
        "200 Connection Established",
      );
      socket.write("hello");
      expect(String((await NodeEvents.EventEmitter.once(socket, "data"))[0])).toBe("hello");
    } finally {
      socket.destroy();
      pac.release();
      remote.close();
    }
  });

  it("checks the certificate of an HTTPS upstream before sending any HTTP request", async () => {
    const cert = await NodeFSP.readFile(
      new URL("../peer/fixtures/localhost-cert.pem", import.meta.url),
      "utf8",
    );
    const key = await NodeFSP.readFile(
      new URL("../peer/fixtures/localhost-key.pem", import.meta.url),
    );
    const received: string[] = [];
    const remote = NodeHttps.createServer({ cert, key }, (req, res) => {
      received.push(req.url!);
      res.end("secure proxy");
    });
    const port = await listen(remote);
    const pac = await startPacForwarder(
      'function FindProxyForURL(){return "HTTPS 127.0.0.1:' + port + '";}',
    );
    const trust = NodeTls.getCACertificates();
    try {
      expect((await request(pac.url, "http://127.0.0.1:1/sample")).status).toBe(502);
      expect(received).toHaveLength(0);
      NodeTls.setDefaultCACertificates([...trust, cert]);
      expect((await request(pac.url, "http://127.0.0.1:1/sample")).text).toBe("secure proxy");
      expect(received).toEqual(["http://127.0.0.1:1/sample"]);
    } finally {
      NodeTls.setDefaultCACertificates(trust);
      pac.release();
      remote.close();
    }
  });

  it("stops on a SOCKS5 refusal and only advances when the upstream cannot be reached", async () => {
    let hits = 0;
    const target = NodeHttp.createServer((_req, res) => {
      hits++;
      res.end("local");
    });
    const deny = NodeNet.createServer((socket) => {
      socket.once("data", () => {
        socket.write(Buffer.from([5, 0]));
        socket.once("data", () => socket.end(Buffer.from([5, 2, 0, 1, 0, 0, 0, 0, 0, 0])));
      });
    });
    const url = "http://127.0.0.1:" + (await listen(target));
    const port = await listen(deny);
    const pac = await startPacForwarder(
      'function FindProxyForURL(){return "SOCKS5 127.0.0.1:' + port + '; DIRECT";}',
    );
    try {
      expect(await request(pac.url, url)).toEqual({
        status: 502,
        text: "Upstream rejected CONNECT",
      });
      expect(hits).toBe(0);
      await new Promise<void>((done) => deny.close(() => done()));
      expect(await request(pac.url, url)).toEqual({ status: 200, text: "local" });
      expect(hits).toBe(1);
    } finally {
      pac.release();
      if (deny.listening) deny.close();
      target.close();
    }
  });

  it("sends the destination hostname to a SOCKS5 upstream", async () => {
    let host = "";
    const remote = NodeNet.createServer((socket) => {
      socket.once("data", () => {
        socket.write(Buffer.from([5, 0]));
        socket.once("data", (frame: Buffer) => {
          if (frame[3] === 3) host = frame.subarray(5, 5 + frame[4]!).toString();
          socket.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 80]));
          socket.once("data", () =>
            socket.end("HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nsocks"),
          );
        });
      });
    });
    const port = await listen(remote);
    const pac = await startPacForwarder(
      'function FindProxyForURL(){return "SOCKS5 127.0.0.1:' + port + '";}',
    );
    try {
      expect((await request(pac.url, "http://localhost:1/test")).text).toBe("socks");
      expect(host).toBe("localhost");
    } finally {
      pac.release();
      remote.close();
    }
  });

  it("fails closed for unsupported helpers and preserves ordered HTTPS and SOCKS5 hops", () => {
    expect(() =>
      pacRoutes('function FindProxyForURL(url,host){return dnsResolve(host)?"PROXY a:1":"DIRECT"}')(
        "https://localhost",
      ),
    ).toThrow();
    expect(() =>
      pacRoutes("function FindProxyForURL(){while(true){} }")("https://localhost"),
    ).toThrow("could not determine");
    expect(
      pacRoutes(
        'function FindProxyForURL(){return "HTTPS localhost:123; SOCKS5 localhost:1080; DIRECT";}',
      )("https://localhost"),
    ).toEqual([
      { kind: "https", host: "localhost", port: 123 },
      { kind: "socks5", host: "localhost", port: 1080 },
      { kind: "direct" },
    ]);
  });
});
