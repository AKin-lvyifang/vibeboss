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

function interleave(groups: readonly (readonly string[])[]) {
  const edges = new Set<string>();
  const length = Math.max(...groups.map((group) => group.length));
  for (let i = 0; i < length; i++) {
    for (const group of groups) {
      const address = group[i];
      if (address) edges.add(address);
    }
  }
  return [...edges];
}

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

  const unique = regions.map((answers) => [...new Set(answers)]);
  const v4 = interleave(unique.map((ips) => ips.filter((ip) => !ip.includes(":")))).map(
    (ip) => ip + ":7844",
  );
  const v6 = interleave(unique.map((ips) => ips.filter((ip) => ip.includes(":")))).map(
    (ip) => "[" + ip + "]:7844",
  );
  if (family === "4") return v4;
  if (family === "6") return v6;
  if (family !== "auto") return [];

  // cloudflared splits static edges by index parity and activates only the first family
  // in each group. When neither family fills four slots, give each its own group.
  const preferV6 = unique.find((ips) => ips.length > 0)?.[0]?.includes(":");
  const [first, second] = preferV6 ? [v6, v4] : [v4, v6];
  if (first.length >= 4 || second.length < 2) return [...first, ...second];
  if (second.length >= 4 || first.length < 2) return [...second, ...first];
  return interleave([first, second]);
});
