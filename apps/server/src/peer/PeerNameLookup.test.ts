// oxlint-disable effecttsgo/node-builtin-import -- The test serves a plain HTTP proxy.
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";

import { expect, it } from "@effect/vitest";

import type * as Undici from "undici";
import { isPrivatePeer, makePeerDispatcher } from "../vibeboss/PeerEgress.ts";
import { loadUndici } from "../outboundHttp.ts";
import * as PeerNameLookup from "./PeerNameLookup.ts";

const LOOPBACK = [{ address: "127.0.0.1", family: 4 }];

/** A resolver whose lookups stay pending until the test settles them, with a clock it moves. */
const heldResolver = (concurrent: number) => {
  const held = new Map<
    string,
    {
      readonly lookup: Promise<unknown>;
      readonly resolve: (addresses: typeof LOOPBACK) => void;
      readonly reject: (error: Error) => void;
    }
  >();
  const started: Array<string> = [];
  let time = 0;
  /** Settles `host`'s lookup; done once the gate has passed the result on and admitted the next. */
  const settle = (
    host: string,
    how: (lookup: NonNullable<ReturnType<typeof held.get>>) => void,
  ) => {
    const lookup = held.get(host)!;
    held.delete(host);
    how(lookup);
    // Registered after the gate's own handlers, so it runs after them.
    return lookup.lookup.then(
      () => {},
      () => {},
    );
  };
  const names = PeerNameLookup.make(
    {
      concurrent,
      lookup: (host) => {
        started.push(host);
        const { promise, resolve, reject } = Promise.withResolvers<typeof LOOPBACK>();
        held.set(host, { lookup: promise, resolve, reject });
        return promise;
      },
    },
    () => time,
  );
  return {
    started,
    inFlight: () => held.size,
    /** Asks as a connecting socket does: the address, or the lookup's error. */
    ask: (host: string) =>
      new Promise<string | NodeJS.ErrnoException>((resolve) => {
        names.lookup(host, {}, (error, address) =>
          resolve(error ?? (typeof address === "string" ? address : "")),
        );
      }),
    advance: (ms: number) => {
      time += ms;
    },
    answer: (host: string) => settle(host, (lookup) => lookup.resolve(LOOPBACK)),
    fail: (host: string, error: Error = notFound()) =>
      settle(host, (lookup) => lookup.reject(error)),
  };
};

const slowNames = (count: number) => Array.from({ length: count }, (_, i) => `slow-${i}.example`);
const notFound = () => Object.assign(new Error("not found"), { code: "ENOTFOUND" });

it("queues names past the limit instead of refusing them", async () => {
  const resolver = heldResolver(3);
  const hosts = Array.from({ length: 9 }, (_, i) => `peer-${i}.example`);
  const asked = hosts.map(resolver.ask);
  expect(resolver.started).toEqual(hosts.slice(0, 3));
  for (const host of hosts) {
    await resolver.answer(host);
  }
  expect(await Promise.all(asked)).toEqual(hosts.map(() => "127.0.0.1"));
  expect(resolver.started).toEqual(hosts);
});

it("looks a name up once however many connections wait on it, and passes its error on", async () => {
  const resolver = heldResolver(32);
  const asked = [1, 2, 3].map(() => resolver.ask("gone.example"));
  expect(resolver.started).toEqual(["gone.example"]);
  const error = notFound();
  await resolver.fail("gone.example", error);
  expect(await Promise.all(asked)).toEqual([error, error, error]);
});

it("keeps lookups of names that never answer within the limit, and known slow names in few slots", async () => {
  // 28 lookups at once, 7 of them for names known to be slow.
  const resolver = heldResolver(28);
  const slow = slowNames(90);
  // Three listings ask for every name; their requests give up, the lookups cannot.
  for (let round = 0; round < 3; round += 1) {
    for (const host of [...slow, "healthy.example"]) void resolver.ask(host);
  }
  expect(resolver.inFlight()).toBe(28);
  expect(resolver.started).toEqual(slow.slice(0, 28));

  // The resolver gives up on them: they are now known to be slow, and what queued behind
  // them has had nobody waiting for longer than a request lasts, so it is not looked up.
  resolver.advance(10_001);
  await Promise.all(slow.slice(0, 28).map((host) => resolver.fail(host)));
  expect(resolver.inFlight()).toBe(0);

  for (const host of slow.slice(0, 28)) void resolver.ask(host);
  const healthy = resolver.ask("healthy.example");
  expect(resolver.started.slice(28)).toEqual([...slow.slice(0, 7), "healthy.example"]);
  await resolver.answer("healthy.example");
  expect(await healthy).toBe("127.0.0.1");
});

it("looks a name up at once while the names of every other peer, never seen before, are held", async () => {
  const resolver = heldResolver(PeerNameLookup.WORKER_CONCURRENT);
  const slow = slowNames(90);
  for (const host of slow) void resolver.ask(host);
  const healthy = resolver.ask("healthy.example");
  expect(resolver.started).toEqual([...slow, "healthy.example"]);
  await resolver.answer("healthy.example");
  expect(await healthy).toBe("127.0.0.1");
});

it("caps the Windows lookup worker pool to avoid committing 2 GiB of thread stacks", () => {
  const base = {
    executable: process.execPath,
    isExecutable: false,
    environment: process.env,
  };
  const win = PeerNameLookup.makeWorkerResolver({ ...base, platform: "win32" });
  const linux = PeerNameLookup.makeWorkerResolver({ ...base, platform: "linux" });
  const darwin = PeerNameLookup.makeWorkerResolver({ ...base, platform: "darwin" });
  expect(win.concurrent).toBe(16);
  expect(linux.concurrent).toBe(128);
  expect(darwin.concurrent).toBe(128);
});

it("resolves names in a worker process, which is started again after it ends", async () => {
  const resolver = PeerNameLookup.makeWorkerResolver({
    executable: process.execPath,
    isExecutable: false,
    // A preload from the user's NODE_OPTIONS can print to the worker's stdout before its replies.
    environment: {
      ...process.env,
      NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=data:text/javascript,console.log('preloaded')`,
    },
    platform: "win32",
  });
  try {
    const first = await resolver.lookup("localhost", { all: true });
    expect(first.map((found) => found.address)).toEqual(
      expect.arrayContaining([expect.stringMatching(/^(127\.0\.0\.1|::1)$/)]),
    );
    resolver.close();
    const again = await resolver.lookup("localhost", { all: true, family: 4 });
    expect(again.map((found) => found.family)).toContain(4);
  } finally {
    resolver.close();
  }
});

it("stops the worker process when idle and starts a new one on the next lookup", async () => {
  const exited = Promise.withResolvers<number | undefined>();
  const resolver = PeerNameLookup.makeWorkerResolver({
    executable: process.execPath,
    isExecutable: false,
    environment: process.env,
    platform: "win32",
    idleTimeoutMs: 50,
    onWorkerExit: (pid) => {
      exited.resolve(pid);
    },
  });
  try {
    expect(resolver.pid()).toBeUndefined();
    const first = await resolver.lookup("localhost", { all: true });
    expect(first.length).toBeGreaterThan(0);
    const firstPid = resolver.pid();
    expect(firstPid).toBeTypeOf("number");

    expect(await exited.promise).toBe(firstPid);
    expect(resolver.pid()).toBeUndefined();

    const second = await resolver.lookup("localhost", { all: true, family: 4 });
    expect(second.map((found) => found.family)).toContain(4);
    const secondPid = resolver.pid();
    expect(secondPid).toBeTypeOf("number");
    expect(secondPid).not.toBe(firstPid);
  } finally {
    resolver.close();
  }
});

it("leaves a name to the proxy when the request goes through one", async () => {
  const proxy = NodeHttp.createServer((request, response) => {
    response.end(`proxied ${request.url}`);
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  const lookedUp: Array<string> = [];
  const names = PeerNameLookup.make(
    {
      concurrent: 2,
      // This machine resolves nothing: only the proxy knows the peer's name.
      lookup: (host) => {
        lookedUp.push(host);
        return Promise.reject(notFound());
      },
    },
    Date.now,
  );
  const peers = PeerNameLookup.makeFetch(names.lookup, {
    httpProxy: `http://127.0.0.1:${(proxy.address() as NodeNet.AddressInfo).port}`,
    noProxy: "direct.example",
  });
  try {
    const response = await peers.fetch(
      "http://peer.tailnet.example:3773/.well-known/t3/environment",
    );
    expect(await response.text()).toBe(
      "proxied http://peer.tailnet.example:3773/.well-known/t3/environment",
    );
    expect(lookedUp).toEqual([]);
    // A name the proxy settings exclude is still looked up here, through the gate.
    await expect(peers.fetch("http://direct.example:3773/")).rejects.toThrow();
    expect(lookedUp).toEqual(["direct.example"]);
  } finally {
    await peers.close();
    await new Promise((resolve) => proxy.close(resolve));
  }
});

it("uses the current route for each request of a long-lived peer client", async () => {
  const undici = loadUndici();
  const original = undici.getGlobalDispatcher();
  const direct = new undici.Agent();
  const proxy = NodeHttp.createServer((req, res) => res.end("proxy " + req.url));
  const local = NodeHttp.createServer((req, res) => {
    if (req.url === "/redirect") res.writeHead(302, { location: "http://public.example/final" });
    res.end("private");
  });
  const listen = async (server: NodeHttp.Server) => {
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    return (server.address() as NodeNet.AddressInfo).port;
  };
  const proxyUrl = "http://127.0.0.1:" + (await listen(proxy));
  const localPort = await listen(local);
  const routed = new undici.EnvHttpProxyAgent({
    httpProxy: proxyUrl,
    httpsProxy: proxyUrl,
    noProxy: "localhost,127.0.0.1,::1",
  });
  undici.setGlobalDispatcher(direct);
  const names: string[] = [];
  const peer = PeerNameLookup.makeFetch((host, opts, done) => {
    names.push(host);
    const address = host === "public-result.ts.net" ? "203.0.113.1" : "127.0.0.1";
    if (opts.all) done(null, [{ address, family: 4 }]);
    else done(null, address, 4);
  });
  const publicUrl = "http://public.example:" + localPort + "/";
  const tailnet = "http://work.tail.ts.net:" + localPort;
  try {
    expect(await (await peer.fetch(publicUrl)).text()).toBe("private");
    undici.setGlobalDispatcher(routed);
    expect(await (await peer.fetch(publicUrl)).text()).toBe("proxy " + publicUrl);
    expect(await (await peer.fetch(tailnet)).text()).toBe("private");
    expect(await (await peer.fetch(tailnet + "/redirect")).text()).toBe(
      "proxy http://public.example/final",
    );
    expect(await (await peer.fetch("http://127.0.0.1:" + localPort)).text()).toBe("private");
    await expect(peer.fetch("http://public-result.ts.net:" + localPort)).rejects.toThrow();
    expect(names.filter((name) => name === "public.example")).toHaveLength(1);
    undici.setGlobalDispatcher(direct);
    expect(await (await peer.fetch(publicUrl)).text()).toBe("private");
  } finally {
    undici.setGlobalDispatcher(original);
    await Promise.all([peer.close(), direct.destroy(), routed.destroy()]);
    proxy.close();
    local.close();
  }
});

it("limits peer-only direct routing to the specified networks and host suffixes", () => {
  for (const host of [
    "LOCALHOST.",
    "127.0.0.2",
    "[::1]",
    "10.255.0.1",
    "172.16.0.0",
    "172.31.255.255",
    "192.168.10.2",
    "169.254.1.1",
    "100.64.0.0",
    "100.127.255.255",
    "[fc11::1]",
    "[fd12::2]",
    "[febf::1]",
    "[::ffff:c0a8:101]",
    "a.b.ts.net.",
  ])
    expect(isPrivatePeer(host), host).toBe(true);
  for (const host of [
    "172.15.255.255",
    "172.32.0.1",
    "100.63.255.255",
    "100.128.0.0",
    "[fec0::1]",
    "[2001:db8::1]",
    "198.18.0.1",
    "machine.local",
    "device",
    "ts.net",
    "device.ts.net.example",
    "203.0.113.1",
  ])
    expect(isPrivatePeer(host), host).toBe(false);
});

it("dispatches literal LAN and Tailscale IPs directly while the public origin uses the proxy", async () => {
  const undici = loadUndici();
  const lan = new undici.MockAgent();
  const proxy = new undici.MockAgent();
  lan.disableNetConnect();
  proxy.disableNetConnect();
  // Substitute the direct socket transport so these fixture IPs cannot reach the real LAN.
  class DirectFixture extends undici.Agent {
    override dispatch(
      options: Undici.Dispatcher.DispatchOptions,
      handler: Undici.Dispatcher.DispatchHandler,
    ) {
      return lan.dispatch(options, handler);
    }
  }
  const peers = makePeerDispatcher(
    { ...undici, Agent: DirectFixture, getGlobalDispatcher: () => proxy },
    () => {
      throw notFound();
    },
  );
  try {
    for (const host of ["192.168.10.2", "100.65.0.9", "[fd12::2]", "public.example"]) {
      const url = "http://" + host;
      const isPublic = host === "public.example";
      (isPublic ? proxy : lan)
        .get(url)
        .intercept({ path: "/" })
        .reply(200, isPublic ? "proxy" : "private");
      expect(await (await undici.fetch(url, { dispatcher: peers.dispatcher })).text()).toBe(
        isPublic ? "proxy" : "private",
      );
    }
  } finally {
    await Promise.all([peers.close(), lan.close(), proxy.close()]);
  }
});
