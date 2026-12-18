import * as NodeDns from "node:dns";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

export const EdgeLookup = Context.Reference<(hostname: string) => Effect.Effect<readonly string[]>>(
  "vibeboss/FreeTunnelEdges/EdgeLookup",
  {
    defaultValue: () => (hostname) =>
      Effect.tryPromise({
        try: () => NodeDns.promises.lookup(hostname, { all: true }),
        catch: (cause) => new HostProcess.HostnameLookupError({ hostname, cause }),
      }).pipe(
        Effect.map((records) => records.map(({ address }) => address)),
        Effect.orElseSucceed(() => []),
      ),
  },
);

export const resolveFreeTunnelEdges = Effect.gen(function* () {
  const env = yield* HostProcess.Environment;
  if (env.TUNNEL_EDGE?.trim() || env.TUNNEL_REGION?.trim() || env.TUNNEL_EDGE_BIND_ADDRESS?.trim())
    return [];
  const family = env.TUNNEL_EDGE_IP_VERSION?.trim() || "auto";
  const lookup = yield* EdgeLookup;
  const regions = yield* Effect.forEach(
    ["region1.v2.argotunnel.com", "region2.v2.argotunnel.com"],
    (host) =>
      lookup(host).pipe(
        Effect.timeoutOrElse({ duration: "5 seconds", orElse: () => Effect.succeed([]) }),
      ),
    { concurrency: 2 },
  );

  // cloudflared assigns even and odd entries to separate regions. Each uses its first
  // address family until it fails, so keep both families but prefer one with two IPs.
  const addresses = regions.map((answers) => {
    const unique = [...new Set(answers)];
    const v4 = unique.filter((ip) => !ip.includes(":")).map((ip) => ip + ":7844");
    const v6 = unique.filter((ip) => ip.includes(":")).map((ip) => "[" + ip + "]:7844");
    if (family === "4") return v4;
    if (family === "6") return v6;
    if (family !== "auto") return [];
    return v6.length >= 2 && (v4.length < 2 || unique[0]?.includes(":"))
      ? [...v6, ...v4]
      : [...v4, ...v6];
  });
  const edges = new Set<string>();
  for (let i = 0; i < Math.max(...addresses.map((list) => list.length)); i++) {
    for (const region of addresses) {
      const address = region[i];
      if (address) edges.add(address);
    }
  }
  return [...edges];
});
