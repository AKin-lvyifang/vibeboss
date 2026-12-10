// @effect-diagnostics nodeBuiltinImport:off - A loopback proxy records the headers delivered to the upstream.
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";
import { expect, it, vi } from "vite-plus/test";

const sessions = vi.hoisted(() => ({ desktop: vi.fn(), updater: vi.fn() }));
vi.mock("electron", () => ({
  session: {
    defaultSession: { setProxy: sessions.desktop },
    fromPartition: (name: string) => {
      expect(name).toBe("electron-updater");
      return { setProxy: sessions.updater };
    },
  },
}));
import { applyDesktopEgress, pendingDesktopEgress } from "./NetworkEgress.ts";

it("keeps credentials out of Chromium rules and authenticates HTTP and CONNECT at the configured upstream", async () => {
  const expected = "Basic " + Buffer.from("fixture:p@ss").toString("base64");
  const upstream = NodeHttp.createServer((req, res) => {
    res.writeHead(req.headers["proxy-authorization"] === expected ? 200 : 407);
    res.end();
  });
  upstream.on("connect", (req, socket) => {
    socket.end(
      req.headers["proxy-authorization"] === expected
        ? "HTTP/1.1 200 OK\r\n\r\n"
        : "HTTP/1.1 407 Proxy Authentication Required\r\n\r\n",
    );
  });
  await new Promise<void>((done) => upstream.listen(0, "127.0.0.1", done));
  const proxy =
    "http://fixture:p%40ss@127.0.0.1:" + (upstream.address() as NodeNet.AddressInfo).port;
  try {
    await applyDesktopEgress({ http: proxy, https: proxy });
    const config = sessions.desktop.mock.lastCall?.[0];
    expect(sessions.updater.mock.lastCall).toEqual([config]);
    expect(config.proxyRules).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/u);
    for (const method of ["GET", "CONNECT"]) {
      const status = await new Promise<number | undefined>((resolve, reject) => {
        const req = NodeHttp.request(
          config.proxyRules,
          {
            method,
            path: method === "GET" ? "http://127.0.0.2:1/test" : "127.0.0.2:1",
            agent: false,
          },
          (res) => {
            res.resume();
            resolve(res.statusCode);
          },
        );
        req.on("connect", (res, socket) => {
          socket.destroy();
          resolve(res.statusCode);
        });
        req.on("error", reject).end();
      });
      expect(status).toBe(200);
    }
  } finally {
    await applyDesktopEgress(pendingDesktopEgress);
    upstream.close();
  }
});
