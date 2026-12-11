import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { describe } from "vite-plus/test";

import {
  checkRoutes,
  egressProxy,
  type Fetcher,
  makePacResolver,
  parseScutilDns,
  parseScutilPac,
  remotePacProxy,
} from "./EgressRoute.ts";

const PAC = `
var AI = ['*.anthropic.com*', '*.openai.com*'];
var GOOGLE = ['*.googleapis.com*'];
var HK = ['*.cloudflare.com*'];
function FindProxyForURL(url, host) {
  var h = '.' + host;
  for (var i in AI) if (shExpMatch(h, AI[i])) return "PROXY ai-proxy.corp:80";
  for (var i in GOOGLE) if (shExpMatch(h, GOOGLE[i])) return "PROXY ali-proxy.corp:80";
  for (var i in HK) if (shExpMatch(h, HK[i])) return "PROXY hk-proxy.corp:8080";
  return "DIRECT";
}`;

const trace = (ip: string, loc = "DE") => `ip=${ip}\ncolo=FRA\nloc=${loc}\n`;
const echo = (ip: string) => JSON.stringify({ dns: { ip, geo: "Germany - Cloudflare, Inc." } });

interface Call {
  readonly url: string;
  readonly via: string | undefined;
}

/** Answers by URL; `fail` returns an error text for the URLs it matches. */
const fakeFetcher = (fail: (url: string, via?: string) => string | null = () => null) => {
  const calls: Array<Call> = [];
  const fetcher: Fetcher = (url, _timeout, via) =>
    Effect.suspend(() => {
      calls.push({ url, via });
      const error = fail(url, via);
      if (error !== null) return Effect.fail(error);
      if (url.endsWith("proxy.pac")) return Effect.succeed({ status: 200, text: PAC });
      if (url.includes("api.anthropic.com")) {
        return Effect.succeed({ status: 200, text: trace("8.209.74.122") });
      }
      if (url.includes("api.openai.com")) {
        return Effect.succeed({ status: 200, text: trace("8.209.76.143") });
      }
      if (url.includes("cloudflare.com")) {
        return Effect.succeed({ status: 200, text: trace("8.209.74.136") });
      }
      if (url.includes("edns.ip-api.com")) {
        return Effect.succeed({ status: 200, text: echo("172.68.194.36") });
      }
      return Effect.succeed({ status: 404, text: "" });
    });
  return { calls, fetcher };
};

const LOCAL = { address: "127.0.0.1:8118", local: true };
const pacRoute = (pacScript: string) => ({
  source: "pac" as const,
  http: "http://127.0.0.1:8118",
  https: "http://127.0.0.1:8118",
  version: "test",
  pacScript,
  sameRoute: () => false,
});
const SYSTEM = { pacUrl: "http://pac.corp/proxy.pac", dnsServers: ["10.0.0.3"] };

describe("system readers", () => {
  it("decides hosts with the system PAC without resolving them", () => {
    const decide = makePacResolver(PAC);
    expect(decide("https://api.anthropic.com/")).toEqual({
      kind: "proxy",
      address: "ai-proxy.corp:80",
      secure: false,
    });
    expect(decide("http://abc.edns.ip-api.com/json")).toEqual({ kind: "direct" });
    const upstream = (address: string) => remotePacProxy({ kind: "proxy", address, secure: false });
    expect(upstream("DE.INVALID:080")).toBe(upstream("de.invalid"));
  });

  it("decides by the URL really fetched, so http and https can differ", () => {
    const decide = makePacResolver(
      'function FindProxyForURL(url, host) { return url.indexOf("https:") === 0 ? "PROXY up.corp:80" : "DIRECT"; }',
    );
    expect(decide("https://abc.edns.ip-api.com/json")).toEqual({
      kind: "proxy",
      address: "up.corp:80",
      secure: false,
    });
    expect(decide("http://abc.edns.ip-api.com/json")).toEqual({ kind: "direct" });
  });

  it("gives a downloaded PAC no way out to Node", () => {
    const escapes = [
      "isPlainHostName.constructor('return process')()",
      "this.constructor.constructor('return process')()",
      "Function('return process')()",
      "eval('process')",
    ];
    for (const attempt of escapes) {
      const decide = makePacResolver(
        `function FindProxyForURL(url, host) { try { var p = ${attempt}; return p && p.pid ? "PROXY leaked:1" : "DIRECT"; } catch (e) { return "DIRECT"; } }`,
      );
      expect(decide("https://api.anthropic.com/")).toEqual({ kind: "direct" });
    }
  });

  it("reads the PAC URL, resolvers and the agents' proxy", () => {
    expect(
      parseScutilPac(
        "<dictionary> {\n  ProxyAutoConfigEnable : 1\n  ProxyAutoConfigURLString : http://pac.corp/proxy.pac\n}",
      ).url,
    ).toBe("http://pac.corp/proxy.pac");
    expect(parseScutilPac("ProxyAutoConfigEnable : 0").url).toBeNull();
    expect(
      parseScutilDns(
        "nameserver[0] : 10.0.0.3\nnameserver[1] : 10.0.0.2\nnameserver[0] : 10.0.0.3",
      ),
    ).toEqual(["10.0.0.3", "10.0.0.2"]);
    expect(egressProxy({ HTTPS_PROXY: "http://user:pw@127.0.0.1:8118" })).toEqual(LOCAL);
    expect(egressProxy({ HTTPS_PROXY: "http://proxy.example:3128" })).toEqual({
      address: "proxy.example:3128",
      local: false,
    });
    expect(egressProxy({})).toBeNull();
  });

  it("does not borrow a PAC address from a scoped network interface", () => {
    const system = `<dictionary> {
      ProxyAutoConfigEnable : 1
      __SCOPED__ : <dictionary> {
        en0 : <dictionary> {
          ProxyAutoConfigEnable : 0
          ProxyAutoConfigURLString : http://old.invalid/proxy.pac
        }
      }
    }`;
    expect(parseScutilPac(system)).toEqual({ url: null, enabled: true, confirmedDisabled: false });
    const scopedOnly = `<dictionary> {
      __SCOPED__ : <dictionary> {
        en0 : <dictionary> {
          ProxyAutoDiscoveryEnable : 1
        }
      }
      ProxyAutoConfigEnable : 0
    }`;
    expect(parseScutilPac(scopedOnly)).toEqual({
      url: null,
      enabled: true,
      confirmedDisabled: false,
    });
  });

  it("prefers the global PAC only when every enabled scope has a known configuration", () => {
    const rootUrl = "http://root.invalid/pac";
    const root = `ProxyAutoConfigEnable : 1\nProxyAutoConfigURLString : ${rootUrl}`;
    const system = (global: string, en1: string) => `<dictionary> {
      ${global}
      __SCOPED__ : <dictionary> {
        en0 : <dictionary> {
          ProxyAutoConfigEnable : 1
          ProxyAutoConfigURLString : http://first.invalid/pac
        }
        en1 : <dictionary> {
          ${en1}
        }
      }
    }`;
    const second =
      "ProxyAutoConfigEnable : 1\nProxyAutoConfigURLString : http://second.invalid/pac";
    expect(parseScutilPac(system(root, second)).url).toBe(rootUrl);
    const unknown = { enabled: true, url: null, confirmedDisabled: false };
    expect(parseScutilPac(system("", second))).toEqual(unknown);
    expect(parseScutilPac(system(root, "ProxyAutoConfigEnable : 1"))).toEqual(unknown);
    expect(parseScutilPac(system(root, "ProxyAutoDiscoveryEnable : 1"))).toEqual(unknown);
  });
});

describe("checkRoutes", () => {
  it.effect("follows the system PAC behind a local proxy and echoes over the same route", () =>
    Effect.gen(function* () {
      const { calls, fetcher } = fakeFetcher();
      const routes = yield* checkRoutes({
        fetcher,
        proxy: LOCAL,
        route: pacRoute(PAC),
        system: SYSTEM,
      });
      const [anthropic, , antigravity] = routes;

      expect(anthropic?.proxies).toEqual([
        { address: "127.0.0.1:8118", local: true, viaPac: false },
        { address: "ai-proxy.corp:80", local: false, viaPac: true },
      ]);
      expect(anthropic?.exit).toEqual({
        status: "ok",
        data: { ip: "8.209.74.122", loc: "DE", colo: "FRA" },
      });
      expect(anthropic?.localDns).toEqual([]);
      expect(antigravity?.proxies[1]?.address).toBe("ali-proxy.corp:80");
      expect(antigravity?.exit.status).toBe("ok");
      expect(antigravity?.dns).toEqual({
        status: "ok",
        data: { ip: "172.68.194.36", geo: "Germany - Cloudflare, Inc." },
      });
      // Echo hosts the PAC routes elsewhere go straight to the service's upstream proxy.
      const viaFor = (part: string) =>
        calls.filter((call) => call.url.includes(part)).map((call) => call.via);
      expect(viaFor("cloudflare.com")).toEqual(["http://ali-proxy.corp:80"]);
      expect(new Set(viaFor("edns.ip-api.com"))).toEqual(
        new Set(["http://ai-proxy.corp:80", "http://ali-proxy.corp:80"]),
      );
      expect(viaFor("api.anthropic.com")).toEqual([undefined]);
    }),
  );

  it.effect("resolves on this machine when there is no proxy", () =>
    Effect.gen(function* () {
      const { calls, fetcher } = fakeFetcher();
      const routes = yield* checkRoutes({ fetcher, proxy: null, system: SYSTEM });
      expect(routes.map((route) => route.proxies)).toEqual([[], [], []]);
      expect(routes.map((route) => route.localDns)).toEqual([
        ["10.0.0.3"],
        ["10.0.0.3"],
        ["10.0.0.3"],
      ]);
      // Without a local proxy nothing reads the PAC: agents do not follow it.
      expect(calls.some((call) => call.url.endsWith("proxy.pac"))).toBe(false);
      expect(calls.every((call) => call.via === undefined)).toBe(true);
    }),
  );

  it.effect("locates where the route broke", () =>
    Effect.gen(function* () {
      const down = fakeFetcher((url) =>
        url.endsWith("proxy.pac") ? null : "ECONNREFUSED / connect ECONNREFUSED 127.0.0.1:8118",
      );
      const [refused] = yield* checkRoutes({
        fetcher: down.fetcher,
        proxy: LOCAL,
        route: pacRoute(PAC),
        system: SYSTEM,
      });
      expect(refused?.reach).toMatchObject({ ok: false, failedAt: 0 });

      const rejected = fakeFetcher((url, via) =>
        url.includes("api.anthropic.com")
          ? "UND_ERR_ABORTED / Proxy response (403) !== 200 when HTTP Tunneling"
          : via === undefined && url.includes("api.openai.com")
            ? "超时 timeout"
            : null,
      );
      const [anthropic, openai] = yield* checkRoutes({
        fetcher: rejected.fetcher,
        proxy: LOCAL,
        route: pacRoute(PAC),
        system: SYSTEM,
      });
      expect(anthropic?.reach).toMatchObject({ ok: false, failedAt: 1 });
      expect(openai?.reach).toMatchObject({ ok: false, failedAt: "service" });
    }),
  );

  it.effect("does not echo over another route when the PAC sends the service direct", () =>
    Effect.gen(function* () {
      const { fetcher } = fakeFetcher();
      const directOnly = `function FindProxyForURL(url, host) {
        return shExpMatch(host, "*.ip-api.com") ? "PROXY hk-proxy.corp:8080" : "DIRECT";
      }`;
      const routes = yield* checkRoutes({
        fetcher: (url, timeout, via) =>
          url.endsWith("proxy.pac")
            ? Effect.succeed({ status: 200, text: directOnly })
            : fetcher(url, timeout, via),
        proxy: LOCAL,
        route: pacRoute(directOnly),
        system: SYSTEM,
      });
      expect(routes[0]?.pacDirect).toBe(true);
      expect(routes[0]?.proxies).toHaveLength(1);
      expect(routes[0]?.localDns).toEqual(["10.0.0.3"]);
      expect(routes[0]?.dns).toEqual({ status: "skipped", reason: "route_differs" });
    }),
  );

  it.effect("does not trust an echo when the PAC in use cannot be read", () =>
    Effect.gen(function* () {
      const { fetcher } = fakeFetcher((url) => (url.endsWith("proxy.pac") ? "超时 timeout" : null));
      const routes = yield* checkRoutes({ fetcher, proxy: LOCAL, system: SYSTEM });
      expect(routes[0]?.exit.status).toBe("ok");
      expect(routes[0]?.dns).toEqual({ status: "skipped", reason: "route_differs" });
      expect(routes[2]?.exit).toEqual({ status: "skipped", reason: "route_differs" });
    }),
  );
});
