// oxlint-disable effecttsgo/node-builtin-import -- OAuth redirects must use an OS-assigned loopback port.
import * as NodeHttp from "node:http";
import { oauthCallbackOptions } from "@t3tools/shared/oauthCallback";
import * as Effect from "effect/Effect";

export const listen = (state: string, port = 0) =>
  Effect.callback<
    {
      redirectUri: string;
      close: () => void;
      received: Promise<{ url: string; reply: (ok: boolean) => void } | undefined>;
    },
    "port_busy" | "unavailable"
  >((resume) => {
    const callback = Promise.withResolvers<
      { url: string; reply: (ok: boolean) => void } | undefined
    >();
    let redirectUri = "";
    let received = false;
    const server = NodeHttp.createServer(oauthCallbackOptions, (request, response) => {
      response.setHeader("cache-control", "no-store");
      response.setHeader("connection", "close");
      response.setHeader("content-type", "text/plain; charset=utf-8");
      const address = "http://" + request.headers.host + request.url;
      const url = URL.canParse(address) ? new URL(address) : undefined;
      if (
        received ||
        request.method !== "GET" ||
        !url ||
        url.origin + url.pathname !== redirectUri ||
        url.searchParams.get("state") !== state ||
        !(url.searchParams.get("code") || url.searchParams.get("error"))
      ) {
        response.writeHead(400).end("Invalid callback.");
        return;
      }
      received = true;
      callback.resolve({
        url: address,
        reply: (ok) =>
          response
            .writeHead(ok ? 200 : 400)
            .end(
              ok
                ? "登录成功，可以关闭此页面并返回 VibeBoss。\nSigned in. Return to VibeBoss."
                : "登录未完成，请返回 VibeBoss。\nSign-in failed. Return to VibeBoss.",
            ),
      });
    });
    const close = () => {
      callback.resolve(undefined);
      server.close();
    };
    server.on("error", (err: NodeJS.ErrnoException) =>
      resume(Effect.fail(err.code === "EADDRINUSE" ? "port_busy" : "unavailable")),
    );
    server.listen(port, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        close();
        resume(Effect.fail("unavailable"));
        return;
      }
      redirectUri = "http://127.0.0.1:" + address.port + "/callback";
      resume(Effect.succeed({ redirectUri, close, received: callback.promise }));
    });
    return Effect.sync(close);
  });
