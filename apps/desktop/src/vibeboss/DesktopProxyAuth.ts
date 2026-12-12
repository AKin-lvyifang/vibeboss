// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- Electron proxy authentication uses a bounded native request and an in-memory secret.
import * as NodeCrypto from "node:crypto";
import * as Electron from "electron";
import { RequestError, Server } from "proxy-chain";

/** net.fetch has no login callback. Authenticate Chromium's proxy cache on a
 * loopback-only challenge, without sending a probe to the user's upstream. */
export async function createDesktopProxyRelay(upstream: URL) {
  const token = NodeCrypto.randomBytes(32).toString("base64url");
  let challenge: { accepted: boolean } | undefined;
  const server: Server = new Server({
    host: "127.0.0.1",
    port: 0,
    prepareRequestFunction: ({ username, password, hostname, port }) => {
      if (username !== "vibeboss" || password !== token) return { requestAuthentication: true };
      if (hostname === "127.0.0.2" && port === server.port) {
        if (challenge) challenge.accepted = true;
        // The challenge ends here for both HTTP requests and HTTPS CONNECT.
        throw new RequestError("Local proxy authentication complete", 403);
      }
      return { upstreamProxyUrl: upstream.href };
    },
  });
  await server.listen();
  const url = "http://127.0.0.1:" + server.port;
  return {
    url,
    close: () => server.close(true),
    async authenticate(session: Electron.Session, scheme: "http" | "https") {
      const probe = { accepted: false };
      const target = scheme + "://127.0.0.2:" + server.port + "/";
      if ((await session.resolveProxy(target)) !== "PROXY 127.0.0.1:" + server.port)
        throw new Error("Local proxy authentication route unavailable");
      challenge = probe;
      try {
        await new Promise<void>((resolve, reject) => {
          const request = Electron.net.request({
            url: target,
            session,
            method: "HEAD",
            redirect: "error",
          });
          const timer = setTimeout(() => {
            reject(new Error("Local proxy authentication timed out"));
            request.abort();
          }, 5000);
          const finish = () => {
            clearTimeout(timer);
            if (probe.accepted) resolve();
            else reject(new Error("Local proxy authentication failed"));
          };
          let answered = false;
          request.on("login", (info, reply) => {
            if (answered || !info.isProxy || info.host !== "127.0.0.1" || info.port !== server.port)
              return reply();
            answered = true;
            reply("vibeboss", token);
          });
          request.once("error", finish);
          request.once("response", (response) => {
            response.on("data", () => {});
            response.once("end", finish);
            response.once("error", finish);
          });
          request.end();
        });
      } finally {
        challenge = undefined;
      }
    },
  };
}
