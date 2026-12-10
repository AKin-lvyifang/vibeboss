// Runs in a real Electron main process. The parent supplies a disposable profile.
const { app, net, session } = require("electron");
const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");
const { ElectronHttpExecutor } = require("electron-updater/out/electronHttpExecutor.js");

app.setPath("userData", process.argv[2]);
app.commandLine.appendSwitch("disable-background-networking");
// Block background networking before the fixture installs its loopback proxies.
app.commandLine.appendSwitch("proxy-server", "http://127.0.0.1:1");

async function run() {
  const { applyDesktopEgress, pendingDesktopEgress } = await import("../NetworkEgress.ts");
  const target = "http://127.0.0.2:31874/probe";
  const tunnel = "https://127.0.0.2:31874/";
  const seen = [];
  const expected = "Basic " + Buffer.from("fixture:p@ss").toString("base64");
  const upstream = http.createServer((req, res) => {
    seen.push([req.method, req.headers["proxy-authorization"] === expected]);
    res.end("from upstream");
  });
  upstream.on("connect", (req, socket) => {
    seen.push(["CONNECT", req.headers["proxy-authorization"] === expected]);
    // The test ends the tunnel at this proxy. The destination is never dialed.
    socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const upstreamPort = upstream.address().port;
  const auth = "http://fixture:p%40ss@127.0.0.1:" + upstreamPort;
  const plain = "http://127.0.0.1:" + upstreamPort;
  try {
    await applyDesktopEgress({ http: auth, https: auth });
    const actual = await session.defaultSession.resolveProxy(target);
    assert.match(actual, /^PROXY 127\.0\.0\.1:\d+$/);
    const relayPort = Number(actual.split(":").at(-1));
    assert.deepEqual(seen, []);

    async function ordinaryClient(method, credentials) {
      return new Promise((resolve, reject) => {
        const req = http.request(
          {
            host: "127.0.0.1",
            port: relayPort,
            method,
            path: method === "CONNECT" ? "127.0.0.2:31874" : target,
            headers: credentials ? { "Proxy-Authorization": credentials } : {},
            agent: false,
          },
          (res) => {
            res.resume();
            resolve(res.statusCode);
          },
        );
        req.once("connect", (res, socket) => {
          socket.destroy();
          resolve(res.statusCode);
        });
        req.once("error", reject).end();
      });
    }
    for (const method of ["GET", "CONNECT"]) {
      for (const supplied of [undefined, expected])
        assert.equal(await ordinaryClient(method, supplied), 407);
    }
    assert.deepEqual(seen, []);

    assert.equal(await (await net.fetch(target)).text(), "from upstream");
    assert.equal(await (await net.fetch(target, { credentials: "omit" })).text(), "from upstream");
    const executor = new ElectronHttpExecutor();
    await new Promise((resolve, reject) => {
      const request = executor.createRequest(
        { protocol: "http:", hostname: "127.0.0.2", port: 31874, path: "/updater", method: "GET" },
        (res) => {
          assert.equal(res.statusCode, 200);
          res.resume();
          res.once("end", resolve);
        },
      );
      request.once("error", reject).end();
    });
    assert.deepEqual(seen, [
      ["GET", true],
      ["GET", true],
      ["GET", true],
    ]);

    // Check an authenticated HTTPS-only rule with a fresh Chromium auth cache.
    await session.defaultSession.clearAuthCache();
    await session.fromPartition("electron-updater", { cache: false }).clearAuthCache();
    await applyDesktopEgress({ http: plain, https: auth });
    await assert.rejects(net.fetch(tunnel));
    assert.deepEqual(seen.at(-1), ["CONNECT", true]);

    await applyDesktopEgress({ http: plain, https: plain });
    assert.equal(
      await session.defaultSession.resolveProxy(target),
      "PROXY 127.0.0.1:" + upstreamPort,
    );
    await assert.rejects(ordinaryClient("GET"), { code: "ECONNREFUSED" });
  } finally {
    await applyDesktopEgress(pendingDesktopEgress);
    upstream.close();
  }
}
app
  .whenReady()
  .then(run)
  .then(
    () => app.exit(0),
    (error) => {
      console.error(error);
      app.exit(1);
    },
  );
