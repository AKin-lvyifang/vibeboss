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
