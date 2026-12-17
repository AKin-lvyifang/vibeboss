import * as NodeAssert from "node:assert/strict";
import { test } from "vite-plus/test";
import { fixture, machine } from "./fixture.mjs";

const request = (action, generation = 0, port = 3773) => ({
  action,
  generation,
  ...(action === "claim" ? { port } : {}),
});
const run = (name, fn) =>
  test(name, async (t) => {
    const f = await fixture();
    t.onTestFinished(() => f.mf.dispose());
    const a = await f.register();
    await fn({ ...f, a, call: (...args) => f.send(a.request(request(...args))) });
  });
run(
  "invite consumed once; invalid signature, altered body/path, stale and duplicate proof fail",
  async ({ a, send, invite, api }) => {
    const code = await invite();
    const b = machine();
    const first = b.request({ action: "register", invite: code });
    NodeAssert.equal((await send(first)).code, 200);
    NodeAssert.equal((await send(first)).code, 401);
    NodeAssert.equal(
      (await send(machine().request({ action: "register", invite: code }))).code,
      403,
    );
    const input = request("claim");
    const valid = a.request(input);
    for (const bad of [
      { ...valid, body: JSON.stringify(request("claim", 0, 8080)) },
      { ...valid, path: "/v1/tunnel/release" },
      { ...valid, proof: valid.proof.slice(0, -5) },
      ...[
        { iat: 1, exp: 100 },
        { exp: Number.MAX_SAFE_INTEGER },
        { v: 2 },
        { aud: "https://another.test" },
        { method: "GET" },
        { fingerprint: "wrong" },
      ].map((p) => a.request(input, p)),
    ])
      NodeAssert.equal((await send(bad)).code, 401);
    const pair = await Promise.all([send(valid), send(valid)]);
    NodeAssert.deepEqual(pair.map((x) => x.code).sort(), [200, 401]);
    NodeAssert.equal(api.tunnels.size, 1);
  },
);
run(
  "100 simultaneous claims and repeat claim retain a single assignment",
  async ({ call, api }) => {
    const out = await Promise.all(Array.from({ length: 100 }, () => call("claim")));
    NodeAssert.ok(out.some((r) => r.code === 200));
    NodeAssert.ok(out.every((r) => r.code === 200 || r.status === "busy"));
    const old = out.find((r) => r.hostname);
    NodeAssert.equal((await call("claim")).hostname, old.hostname);
    NodeAssert.equal(api.tunnels.size, 1);
    NodeAssert.equal(api.records.size, 1);
  },
);
run("last of 150 slots is reserved exactly once", async ({ db, register, call, send, api }) => {
  await db
    .prepare(
      "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<149) INSERT INTO invites(digest,environment,fingerprint) SELECT i,i,i FROM n",
    )
    .run();
  await db
    .prepare(
      "INSERT INTO allocations(environment,generation,state,hostname,name,port,renewed) SELECT environment,0,'ready',environment,environment,1,unixepoch() FROM invites WHERE length(environment)<4",
    )
    .run();
  const b = await register();
  const results = await Promise.all([call("claim"), send(b.request(request("claim")))]);
  NodeAssert.equal(results.filter((r) => r.code === 200).length, 1);
  NodeAssert.equal(
    (results[0].code === 200 ? await send(b.request(request("claim"))) : await call("claim"))
      .status,
    "full",
  );
  NodeAssert.equal(api.tunnels.size, 1);
});
run("DNS and account headroom both cap admission", async ({ api, call }) => {
  api.otherDns = 200;
  NodeAssert.equal((await call("claim")).status, "full");
  api.otherDns = 0;
  api.otherTunnels = 1000;
  NodeAssert.equal((await call("claim")).status, "full");
  NodeAssert.equal(api.writes.length, 0);
});
run(
  "no cross-machine renewal, release or client-selected provider resources",
  async ({ a, register, send, call, api }) => {
    await call("claim");
    const b = await register();
    const other = machine(a.environmentId);
    for (const action of ["renew", "release"]) {
      NodeAssert.equal((await send(other.request(request(action)))).code, 403);
      NodeAssert.equal(
        (await send(b.request({ ...request(action), environmentId: a.environmentId }))).code,
        400,
      );
    }
    for (const extra of [
      { hostname: "other.test" },
      { tunnelId: "other" },
      { port: 0 },
      { port: 65536 },
      { port: 1.5 },
    ])
      NodeAssert.equal((await send(b.request({ ...request("claim"), ...extra }))).code, 400);
    NodeAssert.equal(api.tunnels.size, 1);
    NodeAssert.equal(api.records.size, 1);
  },
);
run("a lost create reply resumes by name without another tunnel", async ({ api, db, call }) => {
  api.lost = true;
  NodeAssert.equal((await call("claim")).code, 503);
  await db.prepare("UPDATE gate SET resume=0").run();
  NodeAssert.equal((await call("claim")).code, 200);
  NodeAssert.equal(api.writes.filter((x) => x === "POST cfd_tunnel").length, 1);
});
run(
  "DNS publication followed by failed D1 checkpoint is recoverable",
  async ({ db, call, api }) => {
    await db
      .prepare(
        "CREATE TRIGGER broken BEFORE UPDATE OF dns ON allocations WHEN NEW.dns IS NOT NULL BEGIN SELECT RAISE(ABORT,'injected'); END",
      )
      .run();
    NodeAssert.equal((await call("claim")).code, 503);
    NodeAssert.equal(api.records.size, 1);
    await db.prepare("DROP TRIGGER broken").run();
    NodeAssert.equal((await call("claim")).code, 200);
    NodeAssert.equal(api.writes.filter((x) => x === "POST dns_records").length, 1);
  },
);
run("429 and 5xx block subsequent API traffic until Retry-After", async ({ db, call, api }) => {
  for (const status of [429, 503]) {
    api.fail = status;
    NodeAssert.equal((await call("claim")).retry, "17");
    const n = api.requests;
    NodeAssert.equal((await call("claim")).status, "busy");
    NodeAssert.equal(api.requests, n);
    await db.prepare("UPDATE gate SET resume=0").run();
  }
  NodeAssert.equal((await call("claim")).code, 200);
});
run(
  "change port updates only the owned route, wrong readback never issues a token",
  async ({ api, call }) => {
    const first = await call("claim");
    api.wrong = true;
    NodeAssert.equal((await call("claim", 0, 4020)).status, "configuration-mismatch");
    api.wrong = false;
    const second = await call("claim", 1, 4020);
    NodeAssert.equal(second.hostname, first.hostname);
    NodeAssert.deepEqual([...api.tunnels.values()][0].rules.config.ingress, [
      { hostname: first.hostname, service: "http://127.0.0.1:4020" },
      { service: "http_status:404" },
    ]);
    NodeAssert.equal((await call("release", 0)).code, 409);
  },
);
run(
  "release racing replacement preserves the address without deleting a newer allocation",
  async ({ call, api }) => {
    const first = await call("claim");
    const [r, c] = await Promise.all([call("release"), call("claim")]);
    if (r.status === "busy") NodeAssert.equal((await call("release")).status, "released");
    else NodeAssert.ok(c.status === "busy" || c.code === 409 || c.code === 200);
    const second = await call("claim", 1);
    NodeAssert.equal(second.code, 200);
    NodeAssert.equal(first.hostname, second.hostname);
    NodeAssert.equal((await call("release", 0)).code, 409);
    NodeAssert.equal(api.tunnels.size, 1);
  },
);
run(
  "an existing 0002 release and invitation binding survive an issuer upgrade",
  async ({ db, call, a, send, api }) => {
    const hostname = "vb-" + "b".repeat(32) + ".tunnel.test";
    await db.prepare("INSERT INTO reserved_hosts VALUES(?)").bind(hostname).run();
    await db
      .prepare(
        "INSERT INTO allocations(environment,generation,state,hostname,name,tunnel,dns,port,renewed,step) VALUES(?,9,'released',?,'retired','old','old',3021,1,4)",
      )
      .bind(a.environmentId, hostname)
      .run();
    const known = await send(a.request({ action: "register" }));
    NodeAssert.equal(known.generation, 9);
    NodeAssert.equal((await call("claim", known.generation)).hostname, hostname);
    NodeAssert.equal((await call("release", 8)).code, 409);
    NodeAssert.equal(api.tunnels.size, 1);
    NodeAssert.equal(api.records.size, 1);
  },
);
run(
  "new claims below pressure keep stale resources, even after a long absence",
  async ({ db, call, register, send, api }) => {
    await call("claim");
    await db.prepare("UPDATE allocations SET renewed=0").run();
    api.otherDns = 178;
    api.otherTunnels = 898;
    const next = await register();
    NodeAssert.equal((await send(next.request(request("claim")))).status, "ready");
    NodeAssert.equal((await call("renew")).status, "renewed");
    NodeAssert.equal(api.tunnels.size, 2);
  },
);
run(
  "an enrolled machine keeps its address after 60 idle days and an explicit release",
  async ({ db, call, api, cron, a, send }) => {
    const first = await call("claim");
    const old = [...api.tunnels.values()][0];
    await db.prepare("UPDATE allocations SET renewed=unixepoch()-60*86400").run();
    const n = api.requests;
    await cron();
    NodeAssert.equal((await call("renew")).status, "renewed");
    NodeAssert.equal(api.requests, n);
    const released = await call("release");
    NodeAssert.equal(api.tunnels.size + api.records.size, 0);
    NodeAssert.ok(old.rotated && old.disconnected);
    const known = await send(a.request({ action: "register" }));
    NodeAssert.equal(known.generation, released.generation);
    const next = await call("claim", known.generation);
    NodeAssert.equal(next.hostname, first.hostname);
    NodeAssert.ok(!api.tunnels.has(old.id));
    NodeAssert.equal(await db.prepare("SELECT COUNT(*) n FROM reserved_hosts").first("n"), 1);
    NodeAssert.equal((await call("release", 0)).code, 409);
    NodeAssert.equal(api.tunnels.size, 1);
  },
);
run(
  "foreign DNS on a returning address blocks issuance without changing the address",
  async ({ api, call, db }) => {
    const first = await call("claim");
    const released = await call("release");
    api.collision = true;
    NodeAssert.equal((await call("claim", released.generation)).status, "dns-conflict");
    NodeAssert.equal(
      await db.prepare("SELECT hostname FROM allocations").first("hostname"),
      first.hostname,
    );
    NodeAssert.equal(api.records.size, 1);
    NodeAssert.ok(api.records.has("outside"));
    NodeAssert.equal(api.tunnels.size, 0);
  },
);
for (const resource of ["product", "dns", "tunnel"]) {
  run(
    resource + " pressure reclaims exactly the oldest offline machine on demand",
    async ({ api, db, register, send, call, cron }) => {
      const first = await call("claim");
      const second = await register();
      const offline = [...api.tunnels.values()][0];
      offline.status = "down";
      offline.conns_inactive_at = "2020-01-01T00:00:00Z";
      await send(second.request(request("claim", 0, 4774)));
      await db.prepare("UPDATE allocations SET renewed=port").run();
      if (resource === "product") {
        await db
          .prepare(
            "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<133) INSERT INTO invites(digest,environment,fingerprint) SELECT i,i,i FROM n",
          )
          .run();
        await db
          .prepare(
            "INSERT INTO allocations(environment,generation,state,hostname,name,port,renewed) SELECT environment,0,'ready',environment,environment,1,unixepoch() FROM invites WHERE length(environment)<4",
          )
          .run();
      } else if (resource === "dns") api.otherDns = 178;
      else api.otherTunnels = 898;
      await cron();
      NodeAssert.equal(api.tunnels.size, 2);
      const third = await register();
      NodeAssert.equal((await send(third.request(request("claim")))).status, "ready");
      NodeAssert.equal(api.tunnels.size, 2);
      NodeAssert.equal((await call("renew")).code, 409);
      NodeAssert.equal((await send(second.request(request("renew")))).code, 200);
      NodeAssert.equal((await call("claim", 1)).hostname, first.hostname);
      NodeAssert.equal((await call("release", 0)).code, 409);
    },
  );
}
run(
  "full capacity protects recent, connected, uncertain and concurrently renewed machines",
  async ({ api, db, register, call, send }) => {
    await call("claim");
    const next = await register();
    api.otherDns = 199;
    const row = [...api.tunnels.values()][0];
    const claim = () => send(next.request(request("claim")));
    await db.prepare("UPDATE allocations SET renewed=unixepoch()-86390").run();
    NodeAssert.equal((await claim()).status, "full");
    for (const status of ["healthy", "degraded", undefined, "down", "inactive"]) {
      await db.prepare("UPDATE allocations SET renewed=0,reap_after=0").run();
      row.status = status;
      if (status === "down") row.conns_inactive_at = "2999-01-01T00:00:00Z";
      if (status === "inactive")
        api.onRead = async () => {
          await db.prepare("UPDATE allocations SET renewed=unixepoch()").run();
        };
      NodeAssert.equal((await claim()).status, "full");
      NodeAssert.equal(api.tunnels.size, 1);
      NodeAssert.ok(!row.rotated);
    }
  },
);
run(
  "new enrollments are limited per IP per day without blocking returning machines",
  async ({ a, send, register, invite }) => {
    await register();
    await register();
    NodeAssert.equal(
      (await send(machine().request({ action: "register", invite: await invite() }))).code,
      403,
    );
    NodeAssert.equal((await send(a.request({ action: "register" }))).code, 200);
  },
);
run(
  "close after failed port readback releases the same pending allocation but not its replacement",
  async ({ call, api }) => {
    const first = await call("claim");
    api.wrong = true;
    NodeAssert.equal((await call("claim", 0, 4020)).status, "configuration-mismatch");
    const closed = await call("release", 0);
    NodeAssert.equal(closed.status, "released");
    NodeAssert.equal(api.tunnels.size + api.records.size, 0);
    api.wrong = false;
    const next = await call("claim", closed.generation, 4020);
    NodeAssert.equal(next.status, "ready");
    NodeAssert.equal(next.hostname, first.hostname);
    NodeAssert.equal((await call("release", 0)).code, 409);
    NodeAssert.equal(api.tunnels.size, 1);
  },
);
run(
  "a foreign tunnel cannot starve a valid offline candidate",
  async ({ db, a, register, send, api }) => {
    const owners = [a, await register()];
    for (const [index, m] of owners.entries()) {
      NodeAssert.equal((await send(m.request(request("claim", 0, 4773 + index)))).status, "ready");
      await db
        .prepare("UPDATE allocations SET renewed=? WHERE environment=?")
        .bind(index + 1, m.environmentId)
        .run();
    }
    const [first, last] = api.tunnels.values();
    first.name = "foreign-a";
    api.otherDns = 198;
    const newcomer = await register();
    NodeAssert.equal((await send(newcomer.request(request("claim")))).status, "ready");
    NodeAssert.equal(api.tunnels.has(last.id), false);
    NodeAssert.ok(api.tunnels.has(first.id));
    NodeAssert.equal(api.records.size, 2);
    NodeAssert.equal(
      await db.prepare("SELECT state FROM allocations WHERE port=4774").first("state"),
      "released",
    );
  },
);

run(
  "an owner can reconcile a lost port-change response without retargeting a delayed release",
  async ({ a, api, send, call, db }) => {
    const first = await call("claim");
    const before = await send(a.request({ action: "register" }));
    const delayed = a.request(request("release", before.generation));
    // The old client never receives the committed claim response.
    await call("claim", before.generation, 4020);
    NodeAssert.equal(
      await db.prepare("SELECT state FROM allocations WHERE port=4020").first("state"),
      "ready",
    );
    NodeAssert.equal((await call("release", before.generation)).code, 409);
    const current = await send(a.request({ action: "register" }));
    NodeAssert.ok(before.leaseId);
    NodeAssert.equal(current.leaseId, before.leaseId);
    NodeAssert.equal(current.generation, before.generation + 1);
    const closed = await call("release", current.generation);
    NodeAssert.equal(closed.status, "released");
    NodeAssert.equal(api.records.size + api.tunnels.size, 0);
    const replacement = await call("claim", closed.generation, 4020);
    NodeAssert.equal(replacement.status, "ready");
    NodeAssert.equal(replacement.hostname, first.hostname);
    NodeAssert.notEqual((await send(a.request({ action: "register" }))).leaseId, before.leaseId);
    const writes = api.writes.length;
    NodeAssert.equal((await send(delayed)).code, 409);
    NodeAssert.equal((await call("release", current.generation)).code, 409);
    NodeAssert.equal(api.writes.length, writes);
  },
);

run(
  "a newer port generation cannot be retired by an old pressure check",
  async ({ db, call, api, register, send }) => {
    await call("claim");
    await db.prepare("UPDATE allocations SET renewed=0").run();
    api.otherDns = 199;
    api.onRead = async () => {
      await db
        .prepare(
          "UPDATE allocations SET pending_from=generation,generation=generation+1,state='pending'",
        )
        .run();
    };
    const next = await register();
    NodeAssert.equal((await send(next.request(request("claim")))).status, "full");
    NodeAssert.equal(await db.prepare("SELECT generation FROM allocations").first("generation"), 1);
    NodeAssert.equal(api.tunnels.size, 1);
    NodeAssert.equal(api.records.size, 1);
  },
);
run("scheduled recovery only resumes an interrupted release", async ({ call, api, db, cron }) => {
  const first = await call("claim");
  api.fail = 503;
  NodeAssert.equal((await call("release")).code, 503);
  await db.prepare("UPDATE gate SET resume=0").run();
  await cron();
  NodeAssert.equal(api.tunnels.size + api.records.size, 0);
  NodeAssert.equal((await call("claim", 1)).hostname, first.hostname);
});

run(
  "closing a full wait fences delayed releases without changing the address",
  async ({ a, call, send, api }) => {
    const first = await call("claim");
    const { generation } = await call("release");
    api.otherDns = 200;
    NodeAssert.equal((await call("claim", generation)).status, "full");
    const delayed = a.request(request("release", generation));
    const closed = await call("release", generation);
    api.otherDns = 0;
    const opened = await call("claim", closed.generation);
    NodeAssert.equal(opened.hostname, first.hostname);
    NodeAssert.equal((await send(delayed)).status, "stale-generation");
    NodeAssert.equal(api.tunnels.size, 1);
    NodeAssert.equal((await call("renew", opened.generation)).status, "renewed");
  },
);

run(
  "closing before the first assignment invalidates a delayed claim and is idempotent",
  async ({ a, call, send, api }) => {
    api.otherDns = 200;
    NodeAssert.equal((await call("claim")).status, "full");
    const late = a.request(request("claim"));
    const closed = await call("release");
    NodeAssert.equal((await call("release")).generation, closed.generation);
    api.otherDns = 0;
    NodeAssert.equal((await send(late)).status, "stale-generation");
    NodeAssert.equal(api.tunnels.size + api.records.size, 0);
    const current = await send(a.request({ action: "register" }));
    NodeAssert.equal(current.generation, closed.generation);
    NodeAssert.equal((await call("claim", current.generation)).status, "ready");
  },
);

run(
  "pressure ranks actual disconnects ahead of the oldest renewal",
  async ({ call, api, register, send, db }) => {
    const b = await register(),
      c = await register();
    await call("claim");
    await send(b.request(request("claim", 0, 4773)));
    await db.prepare("UPDATE allocations SET renewed=CASE port WHEN 3773 THEN 1 ELSE 2 END").run();
    const [recent, oldest] = api.tunnels.values();
    Object.assign(recent, {
      status: "down",
      connections: [],
      conns_inactive_at: "2022-01-01T00:00:00Z",
    });
    Object.assign(oldest, {
      status: "down",
      connections: [],
      conns_inactive_at: "2020-01-01T00:00:00Z",
    });
    api.otherDns = 178;
    NodeAssert.equal((await send(c.request(request("claim", 0, 5773)))).status, "ready");
    NodeAssert.ok(api.tunnels.has(recent.id));
    NodeAssert.ok(!api.tunnels.has(oldest.id));
  },
);

run(
  "rechecks a disconnected connector before rotation and selects the next offline machine",
  async ({ call, api, register, send, db }) => {
    const b = await register(),
      c = await register();
    await call("claim");
    await send(b.request(request("claim", 0, 4773)));
    await db.prepare("UPDATE allocations SET renewed=port").run();
    const [back, next] = api.tunnels.values();
    Object.assign(back, {
      status: "down",
      connections: [],
      conns_inactive_at: "2020-01-01T00:00:00Z",
    });
    Object.assign(next, {
      status: "down",
      connections: [],
      conns_inactive_at: "2022-01-01T00:00:00Z",
    });
    api.otherDns = 198;
    const base = api.handle;
    api.handle = async (req) => {
      const response = await base(req);
      if (req.method === "GET" && new URL(req.url).pathname.endsWith("/" + back.id))
        Object.assign(back, { status: "healthy", connections: [{}], conns_inactive_at: null });
      return response;
    };
    NodeAssert.equal((await send(c.request(request("claim", 0, 5773)))).status, "ready");
    NodeAssert.ok(!back.rotated && !back.disconnected && api.tunnels.has(back.id));
    NodeAssert.ok(!api.tunnels.has(next.id));
    NodeAssert.equal((await call("renew")).status, "renewed");
  },
);

run(
  "a pending claim rechecks missing DNS capacity without double-counting its tunnel",
  async ({ call, api }) => {
    api.wrong = true;
    NodeAssert.equal((await call("claim")).status, "configuration-mismatch");
    api.wrong = false;
    api.otherDns = 200;
    const writes = api.writes.length;
    NodeAssert.equal((await call("claim")).status, "full");
    NodeAssert.equal(api.writes.length, writes);
    NodeAssert.equal(api.records.size, 0);
    api.otherDns = 199;
    api.otherTunnels = 999;
    NodeAssert.equal((await call("claim")).status, "ready");
    NodeAssert.equal(api.tunnels.size, 1);
  },
);

run(
  "a pending claim with no tunnel cannot exceed the tunnel limit after an interrupted create",
  async ({ api, call, db }) => {
    api.lost = true;
    NodeAssert.equal((await call("claim")).code, 503);
    api.tunnels.clear();
    await db.prepare("UPDATE gate SET resume=0").run();
    api.otherTunnels = 1000;
    NodeAssert.equal((await call("claim")).status, "full");
    NodeAssert.equal(api.tunnels.size + api.records.size, 0);
    api.otherTunnels = 999;
    NodeAssert.equal((await call("claim")).status, "ready");
  },
);

run(
  "a resumed pressure release rechecks the connector after a failed rotation",
  async ({ call, db, api, register, send, cron }) => {
    await call("claim");
    const [old] = api.tunnels.values();
    const next = await register();
    api.otherDns = 199;
    await db.prepare("UPDATE allocations SET renewed=0").run();
    const handle = api.handle;
    api.handle = async (request) => {
      if (request.method === "PATCH") api.fail = 503;
      return handle(request);
    };
    NodeAssert.equal((await send(next.request(request("claim")))).code, 503);
    api.handle = handle;
    Object.assign(old, { status: "healthy", connections: [{}] });
    await db.prepare("UPDATE gate SET resume=0").run();
    await cron();
    NodeAssert.ok(!old.rotated && !old.disconnected && api.tunnels.has(old.id));
    NodeAssert.equal((await call("renew")).status, "renewed");
  },
);

run(
  "pressure considers later inventory pages when ranking real disconnects",
  async ({ call, register, db, api, send }) => {
    const b = await register(),
      c = await register();
    await call("claim");
    await send(b.request(request("claim", 0, 4773)));
    await db.prepare("UPDATE allocations SET renewed=port").run();
    const [recent, oldest] = api.tunnels.values();
    Object.assign(recent, { status: "down", conns_inactive_at: "2022-01-01T00:00:00Z" });
    Object.assign(oldest, { status: "down", conns_inactive_at: "2020-01-01T00:00:00Z" });
    api.otherDns = 178;
    const base = api.handle;
    api.handle = async (req) => {
      const page = new URL(req.url).searchParams.get("page");
      if (!page) return base(req);
      return Response.json({
        success: true,
        result: [page === "1" ? recent : oldest],
        result_info: { page: Number(page), per_page: 1, total_count: 2 },
      });
    };
    NodeAssert.equal((await send(c.request(request("claim", 0, 5773)))).status, "ready");
    NodeAssert.ok(api.tunnels.has(recent.id) && !api.tunnels.has(oldest.id));
  },
);

for (const change of [
  "shrinks",
  "duplicate id",
  "duplicate name",
  "empty last",
  "short last",
  "recovers",
]) {
  run("inconsistent inventory: " + change, async ({ call, register, send, db, api }) => {
    const b = await register(),
      c = await register();
    await call("claim");
    await send(b.request(request("claim", 0, 4773)));
    await db.prepare("UPDATE allocations SET renewed=0").run();
    const [recent, oldest] = api.tunnels.values();
    Object.assign(recent, {
      status: "down",
      connections: [],
      conns_inactive_at: "2022-01-01T00:00:00Z",
    });
    Object.assign(oldest, {
      status: "down",
      connections: [],
      conns_inactive_at: "2020-01-01T00:00:00Z",
    });
    const external = { name: "external", id: "external" };
    api.otherDns = 178;
    const base = api.handle;
    const pages = [];
    api.handle = async (req) => {
      const page = Number(new URL(req.url).searchParams.get("page"));
      if (!page) return base(req);
      pages.push(page);
      const stable = change === "recovers" && pages.length > 2;
      const total = stable
        ? 2
        : change === "short last"
          ? 4
          : page === 2 && change === "shrinks"
            ? 2
            : 3;
      const result = stable
        ? [recent, oldest]
        : page === 1
          ? [external, recent]
          : change === "duplicate id"
            ? [{ ...recent, name: "another" }]
            : change === "duplicate name"
              ? [{ ...recent, id: "another" }]
              : change === "short last"
                ? [oldest]
                : [];
      return Response.json({
        success: true,
        result,
        result_info: { page, per_page: 2, total_count: total, total_pages: Math.ceil(total / 2) },
      });
    };
    const writes = api.writes.length;
    const newcomer = await send(c.request(request("claim", 0, 5773)));
    if (change === "recovers") {
      NodeAssert.equal(newcomer.status, "ready");
      NodeAssert.deepEqual(pages, [1, 2, 1]);
      NodeAssert.ok(!api.tunnels.has(oldest.id));
    } else {
      NodeAssert.equal(newcomer.status, "full");
      NodeAssert.deepEqual(pages, [1, 2, 1, 2]);
      NodeAssert.equal(api.writes.length, writes);
      NodeAssert.equal(api.tunnels.size, 2);
      NodeAssert.ok(api.tunnels.has(oldest.id));
    }
    NodeAssert.ok(api.tunnels.has(recent.id));
  });
}
