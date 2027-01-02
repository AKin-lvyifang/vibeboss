import { describe, expect, it } from "vite-plus/test";

import { parseScutilProxy, selectEgress } from "./NetworkEgress.ts";

describe("network egress modes", () => {
  it("uses direct only when selected or when system discovery found no proxy", async () => {
    const readSystem = async () => "";
    const inherited = { HTTPS_PROXY: "http://127.0.0.1:8118" };
    expect(
      await selectEgress(
        { networkEgressMode: "system", networkEgressProxyUrl: "" },
        {},
        readSystem,
      ),
    ).toMatchObject({ source: "direct", https: null });
    expect(
      await selectEgress(
        { networkEgressMode: "direct", networkEgressProxyUrl: "" },
        inherited,
        readSystem,
      ),
    ).toMatchObject({ source: "direct", https: null });
    expect(
      await selectEgress(
        { networkEgressMode: "proxy", networkEgressProxyUrl: " http://127.0.0.1:18763 " },
        inherited,
        readSystem,
      ),
    ).toMatchObject({
      source: "custom",
      http: "http://127.0.0.1:18763",
      https: "http://127.0.0.1:18763",
    });
  });
});

describe("parseScutilProxy", () => {
  it("reads an enabled HTTPS proxy", () => {
    expect(
      parseScutilProxy(
        "<dictionary> {\n  HTTPEnable : 0\n  HTTPSEnable : 1\n  HTTPSPort : 7897\n  HTTPSProxy : 127.0.0.1\n}",
      ),
    ).toBe("http://127.0.0.1:7897");
  });

  it("ignores PAC-only settings", () => {
    expect(
      parseScutilProxy(
        "<dictionary> {\n  HTTPEnable : 0\n  HTTPSEnable : 0\n  ProxyAutoConfigEnable : 1\n}",
      ),
    ).toBeNull();
  });
});

it("limits Windows manual and PAC routing to the selected agent operations", async () => {
  const { selectWindowsEgress, routeForAgent } = await import("./VibeBossWindowsProxy.ts");
  const settings = { networkEgressMode: "system", networkEgressProxyUrl: "" } as const;
  const direct = await selectEgress(settings, {}, async () => "");
  const manual = await selectWindowsEgress(direct, settings.networkEgressMode, async () => ({
    server: "http=proxy.test:8001;https=proxy.test:8002",
    pac: "",
  }));
  expect(manual).toMatchObject({
    source: "manual",
    https: "http://proxy.test:8002",
    http: "http://proxy.test:8001",
  });
  const pac = await selectWindowsEgress(
    direct,
    "system",
    async () => ({ server: "", pac: "file:///user.pac" }),
    async () => "function FindProxyForURL(){return 'PROXY proxy.test:8118'}",
  );
  expect(pac?.source).toBe("pac");
  for (const selection of [
    await selectEgress(settings, { HTTPS_PROXY: "http://127.0.0.1:8118" }, async () => ""),
    await selectEgress(
      { ...settings, networkEgressMode: "proxy", networkEgressProxyUrl: "http://127.0.0.1:1234" },
      {},
      async () => "",
    ),
  ]) {
    expect(
      await selectWindowsEgress(selection, "system", async () => {
        throw new Error("unexpected read");
      }),
    ).toBeUndefined();
  }
  expect(
    await selectWindowsEgress(direct, "direct", async () => {
      throw new Error("unexpected read");
    }),
  ).toBeUndefined();
  const base = {
    source: "direct" as const,
    http: null,
    https: null,
    version: "",
    sameRoute: () => true,
  };
  const windows = { ...base, ...manual };
  expect(routeForAgent("deepseek-install", base, windows)).toBe(windows);
  expect(routeForAgent("antigravity", base, windows)).toBe(windows);
  expect(routeForAgent("codex", base, windows)).toBe(base);
  expect(routeForAgent("deepseek", base, windows)).toBe(base);
});

it("keeps the last usable Windows settings on failed reads, but honors explicit changes and disabled proxies", async () => {
  const { makeWindowsSelection } = await import("./VibeBossWindowsProxy.ts");
  const base = await selectEgress(
    { networkEgressMode: "system", networkEgressProxyUrl: "" },
    {},
    async () => "",
  );
  let state: { server: string; pac: string } | undefined;
  let unavailable = false;
  const select = makeWindowsSelection(
    async () => {
      if (!state) throw new Error("unavailable");
      return state;
    },
    async () => {
      if (unavailable) throw new Error("PAC unavailable");
      return "function FindProxyForURL(){return 'PROXY host:8080'}";
    },
  );
  expect(await select(base, "system")).toBeUndefined();
  state = { server: "127.0.0.1:1", pac: "" };
  const manual = await select(base, "system");
  expect(manual?.https).toBe("http://127.0.0.1:1");
  state = undefined;
  expect(await select(base, "system")).toEqual(manual);
  expect(await select(base, "direct")).toBeUndefined();
  state = { server: "", pac: "file:///local.pac" };
  const pac = await select(base, "system");
  expect(pac?.source).toBe("pac");
  unavailable = true;
  expect(await select(base, "system")).toEqual(pac);
  state = { server: "", pac: "" };
  expect(await select(base, "system")).toBeUndefined();
  state = undefined;
  expect(await select(base, "system")).toBeUndefined();
});
