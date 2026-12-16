import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { readPrimaryEnvironmentTarget, resolvePrimaryEnvironmentHttpUrl } from "./target";

function installTestBrowser(url: string) {
  vi.stubGlobal("window", {
    location: new URL(url),
    history: {
      replaceState: vi.fn(),
    },
  });
}

describe("environmentBootstrap", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    installTestBrowser("http://localhost/");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("uses https descriptor urls when the primary environment uses wss", () => {
    installTestBrowser("https://web.example.com/");
    vi.stubEnv("VITE_HTTP_URL", "https://remote.example.com");
    vi.stubEnv("VITE_WS_URL", "wss://remote.example.com");

    expect(resolvePrimaryEnvironmentHttpUrl("/.well-known/t3/environment")).toBe(
      "https://remote.example.com/.well-known/t3/environment",
    );
  });

  describe("with a desktop dev build pinned to loopback", () => {
    beforeEach(() => {
      vi.stubEnv("VITE_HTTP_URL", "http://127.0.0.1:15171");
      vi.stubEnv("VITE_WS_URL", "ws://127.0.0.1:15171");
      vi.stubEnv("VITE_DEV_SERVER_URL", "http://127.0.0.1:7131");
    });

    it("uses the tunnel origin for both session requests and WebSockets in a remote browser", () => {
      installTestBrowser("https://tunnel.example.com/pair");

      expect(resolvePrimaryEnvironmentHttpUrl("/api/auth/session")).toBe(
        "https://tunnel.example.com/api/auth/session",
      );
      expect(readPrimaryEnvironmentTarget()?.target.wsBaseUrl).toBe("wss://tunnel.example.com/");
    });

    it("keeps the local dev server HTTP proxy and direct backend WebSocket", () => {
      installTestBrowser("http://127.0.0.1:7131/pair");

      expect(resolvePrimaryEnvironmentHttpUrl("/api/auth/session")).toBe(
        "http://127.0.0.1:7131/api/auth/session",
      );
      expect(readPrimaryEnvironmentTarget()?.target.wsBaseUrl).toBe("ws://127.0.0.1:15171/");
    });

    it("keeps the configured backend in a desktop renderer without a managed target", () => {
      vi.stubGlobal("window", {
        location: new URL("https://desktop.example.com/"),
        desktopBridge: {
          getLocalEnvironmentEnabled: () => true,
          getLocalEnvironmentBootstraps: () => [],
        },
      });

      expect(resolvePrimaryEnvironmentHttpUrl("/api/auth/session")).toBe(
        "http://127.0.0.1:15171/api/auth/session",
      );
      expect(readPrimaryEnvironmentTarget()?.target.wsBaseUrl).toBe("ws://127.0.0.1:15171/");
    });
  });
});
