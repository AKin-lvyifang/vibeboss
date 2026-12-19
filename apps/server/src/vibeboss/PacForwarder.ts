// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- Node HTTP CONNECT exposes duplex sockets and timeouts for the handshake.
import * as NodeHttp from "node:http";
import * as NodeHttps from "node:https";
import * as NodeNet from "node:net";
import * as NodeTls from "node:tls";
import * as NodeEvents from "node:events";
import type * as NodeStream from "node:stream";
import { SocksClient } from "socks";

import { ipv4FirstConnect } from "./Ipv6Egress.ts";
import { compilePac } from "./EgressRoute.ts";

const TIMEOUT = 5000;
type Candidate =
  | { kind: "direct" }
  | { kind: "http" | "https" | "socks5"; host: string; port: number };

function authority(url: URL) {
  return {
    host: url.hostname.replace(/^\[|\]$/gu, ""),
    port: Number(url.port || (url.protocol === "https:" ? 443 : 80)),
  };
}

export function pacRoutes(script: string) {
  const evaluate = compilePac(script);
  return (url: string): Candidate[] => {
    const result = evaluate(url);
    if (!result?.trim()) throw new Error("PAC could not determine the route");
    return result
      .split(";")
      .filter((part) => part.trim())
      .map((part) => {
        if (part.trim().toUpperCase() === "DIRECT") return { kind: "direct" };
        const match = /^(PROXY|HTTP|HTTPS|SOCKS5)\s+(\[[\da-f:]+\]|[\w.-]+):(\d+)$/iu.exec(
          part.trim(),
        );
        if (!match || Number(match[3]) < 1 || Number(match[3]) > 65535)
          throw new Error("Unsupported PAC proxy");
        const type = match[1]!.toUpperCase();
        return {
          kind: type === "SOCKS5" ? "socks5" : type === "HTTPS" ? "https" : "http",
          host: match[2]!.replace(/^\[|\]$/gu, ""),
          port: Number(match[3]),
        };
      });
  };
}

async function dial(
  host: string,
  port: number,
  secure = false,
  connect?: ReturnType<typeof ipv4FirstConnect>,
) {
  const socket = secure
    ? NodeTls.connect({ host, port, ...(NodeNet.isIP(host) ? {} : { servername: host }) })
    : NodeNet.connect({ host, port, ...connect });
  socket.setTimeout(TIMEOUT, () => socket.destroy(new Error("Proxy connection timed out")));
  try {
    await NodeEvents.EventEmitter.once(socket, secure ? "secureConnect" : "connect");
    socket.setTimeout(0);
    return socket;
  } catch (error) {
    socket.destroy();
    throw error;
  }
}

const proxyRefusal = new Error("Upstream rejected CONNECT");

function connectUpstream(candidate: Exclude<Candidate, { kind: "direct" }>, target: URL) {
  const transport = candidate.kind === "https" ? NodeHttps : NodeHttp;
  const { host, port } = authority(target);
  const address = (NodeNet.isIPv6(host) ? "[" + host + "]" : host) + ":" + port;
  return new Promise<NodeStream.Duplex>((resolve, reject) => {
    const request = transport.request({
      hostname: candidate.host,
      port: candidate.port,
      method: "CONNECT",
      path: address,
      headers: { host: address },
      agent: false,
    });
    const timer = setTimeout(
      () => request.destroy(new Error("Proxy connection timed out")),
      TIMEOUT,
    );
    request.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    request.once("connect", (response, socket, head) => {
      clearTimeout(timer);
      if (response.statusCode !== 200) {
        socket.destroy();
        const temporary = [502, 503, 504].includes(response.statusCode ?? 0);
        reject(temporary ? new Error("Proxy could not establish tunnel") : proxyRefusal);
        return;
      }
      if (head.length) socket.unshift(head);
      resolve(socket);
    });
    request.end();
  });
}

async function connectTo(
  candidate: Candidate,
  target: URL,
  tunnel: boolean,
  lookup?: NodeNet.LookupFunction,
) {
  const dest = authority(target);
  if (candidate.kind === "direct")
    return {
      socket: await dial(dest.host, dest.port, false, ipv4FirstConnect(lookup)),
      absolute: false,
    };
  if (candidate.kind === "socks5") {
    const upstream = await dial(candidate.host, candidate.port);
    try {
      const { socket } = await SocksClient.createConnection({
        existing_socket: upstream,
        command: "connect",
        proxy: { host: candidate.host, port: candidate.port, type: 5 },
        destination: dest,
        timeout: TIMEOUT,
      });
      return { socket, absolute: false };
    } catch {
      upstream.destroy();
      throw proxyRefusal;
    }
  }
  if (tunnel) return { socket: await connectUpstream(candidate, target), absolute: false };
  return {
    socket: await dial(candidate.host, candidate.port, candidate.kind === "https"),
    absolute: true,
  };
}

function failureReason(error: unknown) {
  if (error === proxyRefusal) return proxyRefusal.message;
  if (error instanceof Error) {
    if (error.message === "PAC could not determine the route")
      return "PAC evaluation failed (timeout or unsupported rule)";
    if (error.message === "Unsupported PAC proxy") return "Unsupported PAC proxy";
    if (error.message === "No available PAC route") return "All configured PAC routes failed";
  }
  return "PAC forwarding failed";
}

export async function startPacForwarder(script: string, lookup?: NodeNet.LookupFunction) {
  const decide = pacRoutes(script);
  const sockets = new Set<NodeNet.Socket>();
  async function connect(target: URL, tunnel: boolean) {
    for (const candidate of decide(target.href)) {
      try {
        return await connectTo(candidate, target, tunnel, lookup);
      } catch (error) {
        // An explicit policy or authentication refusal must end the request.
        if (error === proxyRefusal) throw error;
        /* No request bytes sent yet. */
      }
    }
    throw new Error("No available PAC route");
  }
  const server = NodeHttp.createServer((request, response) => {
    const forward = async () => {
      const target = new URL(request.url ?? "");
      if (target.protocol !== "http:" || target.username || target.password)
        throw new Error("Expected an HTTP URL");
      const { socket, absolute } = await connect(target, false);
      if (response.destroyed) {
        socket.destroy();
        return;
      }
      const headers: NodeHttp.OutgoingHttpHeaders = {
        ...request.headers,
        host: target.host,
        connection: "close",
      };
      for (const token of (request.headers.connection ?? "").split(","))
        delete headers[token.trim().toLowerCase()];
      headers.host = target.host;
      headers.connection = "close";
      delete headers["proxy-authorization"];
      delete headers["proxy-connection"];
      const upstream = NodeHttp.request(
        {
          hostname: target.hostname,
          port: Number(target.port || 80),
          method: request.method,
          headers,
          path: absolute ? target.href : target.pathname + target.search,
          createConnection: () => socket,
        },
        (received) => {
          response.writeHead(received.statusCode ?? 502, received.headers);
          received.on("error", () => response.destroy()).pipe(response);
        },
      );
      response.on("close", () => upstream.destroy());
      upstream.on("error", () => {
        if (!response.headersSent) response.writeHead(502);
        response.end();
      });
      request.pipe(upstream);
    };
    void forward().catch((error: unknown) => {
      const message = failureReason(error);
      response.writeHead(502, message);
      response.end(message);
    });
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  server.on("connect", (request, downstream, head) => {
    const forward = async () => {
      const target = new URL("https://" + request.url);
      if (
        target.pathname !== "/" ||
        target.username ||
        target.password ||
        target.hash ||
        target.search
      )
        throw new Error("Invalid CONNECT authority");
      const { socket } = await connect(target, true);
      if (downstream.destroyed) {
        socket.destroy();
        return;
      }
      downstream.on("close", () => socket.destroy());
      socket.on("close", () => downstream.destroy());
      socket.on("error", () => downstream.destroy());
      downstream.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) socket.write(head);
      downstream.pipe(socket);
      socket.pipe(downstream);
    };
    downstream.on("error", () => downstream.destroy());
    void forward().catch((error: unknown) =>
      downstream.end("HTTP/1.1 502 " + failureReason(error) + "\r\nConnection: close\r\n\r\n"),
    );
  });
  server.listen(0, "127.0.0.1");
  await NodeEvents.EventEmitter.once(server, "listening");
  server.unref();
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("PAC listener unavailable");
  let refs = 1;
  const release = () => {
    if (--refs !== 0) return;
    server.close();
    for (const socket of sockets) socket.destroy();
  };
  return {
    url: "http://127.0.0.1:" + address.port,
    decide,
    retain: () => {
      refs++;
      return release;
    },
    release,
  };
}
