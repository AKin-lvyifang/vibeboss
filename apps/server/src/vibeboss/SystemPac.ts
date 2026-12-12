// oxlint-disable effecttsgo/node-builtin-import -- PAC bootstrap needs a pinned intranet DNS lookup before the global dispatcher is ready.
import * as NodeDns from "node:dns";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeHttps from "node:https";
import * as NodeNet from "node:net";
import { loadUndici } from "../outboundHttp.ts";

const MAX_SIZE = 1024 * 1024;

/** Read the measurement PAC through the selected proxy, including when its hostname uses synthetic DNS. */
export async function readProxiedPac(raw: string, proxy: string): Promise<string> {
  const url = new URL(raw);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password)
    throw new Error("Unsupported PAC URL");
  const undici = loadUndici();
  const dispatcher = new undici.ProxyAgent({
    uri: proxy,
    allowH2: false,
    clientFactory: (origin) => new undici.Pool(origin, { allowH2: false }),
  });
  try {
    const response = await undici.fetch(url, {
      dispatcher,
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    if (response.status !== 200 || !response.body) throw new Error("System PAC unavailable");
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > MAX_SIZE) throw new Error("PAC file too large");
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString("utf8");
  } finally {
    await dispatcher.destroy();
  }
}

function localAddress(ip: string) {
  if (NodeNet.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return (
      a === 127 ||
      a === 10 ||
      (a === 172 && b! >= 16 && b! <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254)
    );
  }
  return ip === "::1" || /^(?:f[cd]|fe[89ab])/iu.test(ip);
}

/** Bootstrap from the configured file or intranet endpoint, without entering our own listener. */
export async function readSystemPac(raw: string): Promise<string> {
  const url = new URL(raw);
  if (url.protocol === "file:") {
    const stat = await NodeFSP.stat(url);
    if (!stat.isFile() || stat.size > MAX_SIZE) throw new Error("Invalid PAC file");
    return NodeFSP.readFile(url, "utf8");
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password)
    throw new Error("Unsupported PAC URL");
  const host = url.hostname.replace(/^\[|\]$/gu, "");
  if (NodeNet.isIP(host) && !localAddress(host))
    throw new Error("PAC bootstrap needs an intranet endpoint");
  const client = url.protocol === "https:" ? NodeHttps : NodeHttp;
  return new Promise((resolve, reject) => {
    const req = client.get(
      url,
      {
        agent: false,
        signal: AbortSignal.timeout(5000),
        lookup(name, options, done) {
          NodeDns.lookup(name, { family: options.family ?? 0, all: true }, (error, records) => {
            const addresses = records?.filter((record) => localAddress(record.address));
            const address = addresses?.[0];
            if (error || !address) {
              done(error ?? new Error("PAC bootstrap needs an intranet endpoint"), "", 0);
              return;
            }
            if (options.all) done(null, addresses);
            else done(null, address.address, address.family);
          });
        },
      },
      (response) => {
        if (response.statusCode !== 200) {
          response.destroy();
          reject(new Error("System PAC unavailable"));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("error", reject);
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_SIZE) response.destroy(new Error("PAC file too large"));
          else chunks.push(chunk);
        });
        response.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
      },
    );
    req.on("error", reject);
  });
}
