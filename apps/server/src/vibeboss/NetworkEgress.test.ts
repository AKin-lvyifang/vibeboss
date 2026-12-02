import { describe, expect, it } from "vite-plus/test";

import { parseScutilProxy, resolveEgressProxy } from "./NetworkEgress.ts";

describe("resolveEgressProxy", () => {
  it("follows the proxy the machine exports", () => {
    expect(resolveEgressProxy("system", "", { https_proxy: "http://127.0.0.1:8118" })).toBe(
      "http://127.0.0.1:8118",
    );
  });

  it("leaves the proxy unset when the machine exports none", () => {
    expect(resolveEgressProxy("system", "", {})).toBeNull();
  });

  it("ignores the machine's proxy when set to direct", () => {
    expect(resolveEgressProxy("direct", "", { HTTPS_PROXY: "http://127.0.0.1:8118" })).toBeNull();
  });

  it("uses the entered proxy, or none while it is empty", () => {
    expect(
      resolveEgressProxy("proxy", " http://10.0.0.2:3128 ", {
        HTTPS_PROXY: "http://127.0.0.1:8118",
      }),
    ).toBe("http://10.0.0.2:3128");
    expect(resolveEgressProxy("proxy", "", {})).toBeNull();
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
