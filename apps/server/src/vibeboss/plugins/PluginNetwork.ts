import * as Schema from "effect/Schema";
import { PluginError } from "@t3tools/contracts/vibebossPlugins";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { isPublicFaviconHost } from "@t3tools/shared/hostClassification";
import { currentEgress } from "@t3tools/shared/VibeBossEgress";
import * as Effect from "effect/Effect";
import { publicAddresses } from "../../htmlRender/publicProxy.ts";
import { loadUndici } from "../../outboundHttp.ts";

const isPluginError = Schema.is(PluginError);
export const readUrl = Effect.fn("Plugins.fetch")(function* (
  value: unknown,
  hosts: readonly string[],
  stop: AbortSignal,
) {
  const url = typeof value === "string" ? URL.parse(value) : null;
  if (
    !url ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    !hosts.includes(url.hostname) ||
    !isPublicFaviconHost(url.hostname)
  )
    return yield* new PluginError({ reason: "denied" });
  const networkInterfaces = yield* HostProcess.NetworkInterfaces;
  return yield* Effect.tryPromise({
    try: async (signal) => {
      const addresses = await publicAddresses(url.hostname, new Map(), networkInterfaces);
      const route = currentEgress();
      if (!addresses?.length || route?.error) throw new PluginError({ reason: "denied" });
      const undici = loadUndici();
      const address = addresses[0]!;
      const agent = route?.https
        ? undefined
        : new undici.Agent({
            connect: {
              lookup: (_host, options, cb) => {
                if (options.all) cb(null, addresses);
                else cb(null, address.address, address.family);
              },
            },
          });
      try {
        const response = await undici.fetch(url, {
          ...(agent ? { dispatcher: agent } : {}),
          redirect: "error",
          signal: AbortSignal.any([signal, stop, AbortSignal.timeout(10000)]),
        });
        if (!response.ok || !response.body) throw new PluginError({ reason: "offline" });
        const chunks: Uint8Array[] = [];
        let size = 0;
        for await (const chunk of response.body) {
          size += chunk.length;
          if (size > 1024 * 1024) throw new PluginError({ reason: "resource_limit" });
          chunks.push(chunk);
        }
        return { url: String(value), text: Buffer.concat(chunks).toString("utf8") };
      } finally {
        await agent?.destroy();
      }
    },
    catch: (cause) => (isPluginError(cause) ? cause : new PluginError({ reason: "offline" })),
  });
});
