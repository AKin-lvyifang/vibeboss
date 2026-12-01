import { describe, expect, it } from "vitest";

import { parseScutilProxy, resolveEgressProxy } from "./NetworkEgress.ts";

const noSystemProxy = () => null;

describe("resolveEgressProxy", () => {
  it("follows the proxy the machine exports", () => {
    expect(
      resolveEgressProxy("system", "", { https_proxy: "http://127.0.0.1:8118" }, noSystemProxy),
    ).toBe("http://127.0.0.1:8118");
  });

  it("falls back to the macOS proxy, then to a direct connection", () => {
    expect(resolveEgressProxy("system", "", {}, () => "http://127.0.0.1:7897")).toBe(
      "http://127.0.0.1:7897",
    );
    expect(resolveEgressProxy("system", "", {}, noSystemProxy)).toBeNull();
  });

  it("ignores the machine's proxy when set to direct", () => {
    expect(
      resolveEgressProxy("direct", "", { HTTPS_PROXY: "http://127.0.0.1:8118" }, noSystemProxy),
    ).toBeNull();
  });

  it("uses the entered proxy, or none while it is empty", () => {
    expect(
      resolveEgressProxy(
        "proxy",
        " http://10.0.0.2:3128 ",
        { HTTPS_PROXY: "http://127.0.0.1:8118" },
        noSystemProxy,
      ),
    ).toBe("http://10.0.0.2:3128");
    expect(resolveEgressProxy("proxy", "", {}, noSystemProxy)).toBeNull();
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
