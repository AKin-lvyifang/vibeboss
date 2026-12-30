import * as NodeNet from "node:net";
import { syncPeer } from "@t3tools/contracts/vibebossSync";
import type * as Undici from "undici";

const networks = new NodeNet.BlockList();
for (const [network, bits] of [
  ["127.0.0.0", 8],
  ["10.0.0.0", 8],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
  ["169.254.0.0", 16],
  ["100.64.0.0", 10],
] as const)
  networks.addSubnet(network, bits, "ipv4");
networks.addAddress("::1", "ipv6");
networks.addSubnet("fc00::", 7, "ipv6");
networks.addSubnet("fe80::", 10, "ipv6");

function localAddress(host: string) {
  const family = NodeNet.isIP(host);
  return family !== 0 && networks.check(host, family === 4 ? "ipv4" : "ipv6");
}

export function isPrivatePeer(hostname: string) {
  const host = hostname.toLowerCase().replace(/^\[|\]$|\.$/gu, "");
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".ts.net") ||
    localAddress(host)
  );
}

function localLookup(lookup: NodeNet.LookupFunction): NodeNet.LookupFunction {
  return (host, options, done) =>
    lookup(host, options, (err, address, family) => {
      if (err) return done(err, "");
      if (Array.isArray(address)) {
        const allowed = address.filter((item) => localAddress(item.address));
        if (allowed.length) return done(null, allowed);
      } else if (localAddress(address)) return done(null, address, family);
      done(new Error("Peer name did not resolve to a local or private address"), "");
    });
}

export function makePeerDispatcher(
  undici: typeof Undici,
  lookup: NodeNet.LookupFunction,
  proxy?: Undici.Dispatcher,
) {
  const direct = new undici.Agent({ allowH2: false, connect: { lookup } });
  const privatePeers = new undici.Agent({
    allowH2: false,
    connect: { lookup: localLookup(lookup) },
  });
  // Undici dispatches again for redirects. Recheck both the origin and the active route on each hop.
  const dispatcher = direct.compose(() => (options, handler) => {
    // A skill upload can outlast Undici's five-minute wait for headers.
    // SyncTransport already bounds this request by its encoded size.
    if (options.path === syncPeer.content.path) options = { ...options, headersTimeout: 0 };
    const current = proxy ?? undici.getGlobalDispatcher();
    if (current.constructor === undici.Agent) return direct.dispatch(options, handler);
    if (options.origin && isPrivatePeer(new URL(options.origin).hostname))
      return privatePeers.dispatch(options, handler);
    return current.dispatch(options, handler);
  });
  return {
    dispatcher,
    close: async () => {
      await Promise.all([direct.destroy(), privatePeers.destroy(), proxy?.destroy()]);
    },
  };
}
