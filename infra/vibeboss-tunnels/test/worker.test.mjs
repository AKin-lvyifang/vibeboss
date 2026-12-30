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
  "only enrolled machines with fresh proofs may use a signed entitlement",
  async ({ a, send, api }) => {
    const register = { action: "register" };
    const b = machine();
    const first = b.request(register);
    NodeAssert.equal(
      (await send({ ...first, origin: "https://vibeboss-tunnels.lvyifang123.workers.dev" })).status,
      "invalid-proof",
    );
    NodeAssert.equal((await send(first)).code, 200);
    NodeAssert.equal((await send(first)).status, "replayed");
    NodeAssert.equal((await send(b.request({ ...register, invite: "legacy" }))).code, 400);
    NodeAssert.equal((await send(b.request(register, {}, null))).code, 401);
    NodeAssert.equal(
      (await send(machine().request({ ...register, purpose: "release" }))).code,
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
      "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<149) INSERT INTO machines(environment,fingerprint) SELECT i,i FROM n",
    )
    .run();
  await db
    .prepare(
      "INSERT INTO allocations(environment,generation,state,hostname,name,port,renewed,access_until) SELECT environment,0,'ready',environment,environment,1,unixepoch(),unixepoch()+3600 FROM machines WHERE length(environment)<4",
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
  "an existing release and machine binding survive an issuer upgrade",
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
    resource + " exhaustion reclaims exactly the oldest offline machine on demand",
    async ({ api, db, register, send, call, cron }) => {
      const first = await call("claim");
      const second = await register();
      const offline = [...api.tunnels.values()][0];
      offline.status = "down";
      offline.conns_inactive_at = "2020-01-01T00:00:00Z";
      await send(second.request(request("claim", 0, 4774)));
      await db
        .prepare(
          "UPDATE allocations SET renewed=unixepoch()-CASE port WHEN 3773 THEN 96 ELSE 48 END*3600",
        )
        .run();
      if (resource === "product") {
        await db
          .prepare(
            "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<148) INSERT INTO machines(environment,fingerprint) SELECT i,i FROM n",
          )
          .run();
        await db
          .prepare(
            "INSERT INTO allocations(environment,generation,state,hostname,name,port,renewed,access_until) SELECT environment,0,'ready',environment,environment,1,unixepoch(),unixepoch()+3600 FROM machines WHERE length(environment)<4",
          )
          .run();
      } else if (resource === "dns") api.otherDns = 198;
      else api.otherTunnels = 998;
      await cron();
      NodeAssert.equal(api.tunnels.size, 2);
      const third = await register();
      NodeAssert.equal((await send(third.request(request("claim")))).status, "ready");
      NodeAssert.equal(api.tunnels.size, 2);
      NodeAssert.equal((await call("renew")).code, 409);
      NodeAssert.equal((await send(second.request(request("renew")))).code, 200);
      NodeAssert.equal((await send(third.request(request("release")))).status, "released");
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
      await db.prepare("UPDATE allocations SET renewed=0,observed_alive=0,reap_after=0").run();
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
  "both signatures, purpose, device, key rotation, entitlement limits and jti are enforced",
  async ({ a, send, db, api }) => {
    const now = await db.prepare("SELECT unixepoch() AS t").first("t");
    const input = request("claim");
    const lease = a.entitlement();
    const altered = (value) => {
      const i = value.lastIndexOf(".") + 1;
      return value.slice(0, i) + (value[i] === "a" ? "b" : "a") + value.slice(i + 1);
    };
    const valid = a.request(input, {}, lease);
    for (const invalid of [
      { ...valid, proof: altered(valid.proof) },
      { ...valid, entitlement: a.entitlement() },
      ...[
        null,
        altered(lease),
        a.entitlement({}, { typ: "JWT" }),
        a.entitlement({}, { kid: "unknown" }),
        a.entitlement({}, { alg: "ES384" }),
        ...[
          { scope: "other" },
          { aud: "other" },
          { iss: "other" },
          { bindingVersion: 0 },
          { deviceId: "" },
          { kind: "trial" },
          { entitlementExp: now + 100 },
          { kind: "subscription", entitlementExp: now + 200 },
          { iat: now + 300, exp: now + 400 },
          { exp: now + 30000 },
          { kind: "trial", entitlementExp: now * 1000, exp: now + 500 },
        ].map((patch) => a.entitlement(patch)),
      ].map((value) => a.request(input, {}, value)),
    ])
      NodeAssert.equal((await send(invalid)).code, 401);
    NodeAssert.equal(
      (await send(a.request(input, {}, a.entitlement({ iat: now - 200, exp: now })))).status,
      "access-expired",
    );
    NodeAssert.equal(
      (await send(machine().request({ action: "register" }, {}, lease))).status,
      "device-mismatch",
    );
    NodeAssert.equal(api.requests, 0);
    NodeAssert.equal((await send(valid)).status, "ready");
    const renew = request("renew");
    NodeAssert.equal(
      (await send(a.request(renew, { jti: "repeat-0123456789abcdef" }, lease))).status,
      "renewed",
    );
    const previous = a.entitlement(
      { kind: "trial", entitlementExp: now + 500, exp: now + 500 },
      { kid: "previous" },
    );
    NodeAssert.equal(
      (await send(a.request(renew, { jti: "repeat-0123456789abcdef" }, previous))).status,
      "replayed",
    );
    NodeAssert.equal((await send(a.request(renew, {}, previous))).status, "renewed");
    NodeAssert.ok(
      (await db.prepare("SELECT access_until FROM allocations").first("access_until")) > now + 500,
    );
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
    api.otherDns = 198;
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
    const confirmed = await db
      .prepare("SELECT renewed,last_alive FROM allocations WHERE port=3773")
      .first();
    NodeAssert.equal(confirmed.renewed, 3773);
    NodeAssert.ok(confirmed.last_alive > confirmed.renewed);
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
  "a constant-size swap in a 1000-tunnel account cannot hide the oldest D1 machine",
  async ({ call, api, register, send, db }) => {
    await call("claim");
    const second = await register(),
      next = await register();
    await send(second.request(request("claim", 0, 4773)));
    await db.prepare("UPDATE allocations SET renewed=port").run();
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
    api.otherTunnels = 998;
    const base = api.handle;
    const pages = [];
    const outside = (i) => ({ id: "external-" + i, name: "external-" + i });
    const list = Array.from({ length: 998 }, (_, i) => outside(i));
    list.splice(99, 0, recent, oldest);
    api.handle = async (req) => {
      const page = Number(new URL(req.url).searchParams.get("page"));
      if (!page) return base(req);
      pages.push(page);
      if (page === 2) {
        list.shift();
        list.push(outside(1001));
      }
      return Response.json({
        success: true,
        result: list.slice((page - 1) * 100, page * 100),
        result_info: { page, per_page: 100, count: 100, total_count: 1000, total_pages: 10 },
      });
    };
    NodeAssert.equal((await send(next.request(request("claim", 0, 5773)))).status, "ready");
    NodeAssert.ok(api.tunnels.has(recent.id) && !api.tunnels.has(oldest.id));
    NodeAssert.deepEqual(pages, []);
  },
);

async function seedMachines(db, api, count) {
  await db
    .prepare(
      "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<?) INSERT INTO machines(environment,fingerprint) SELECT i,i FROM n",
    )
    .bind(count)
    .run();
  await db
    .prepare(
      "INSERT INTO allocations(environment,generation,state,hostname,name,tunnel,port,renewed,access_until) SELECT environment,0,'ready',environment,'name-'||environment,environment,1,CAST(environment AS INTEGER),unixepoch()+3600 FROM machines WHERE length(environment)<4",
    )
    .run();
  for (let i = 1; i <= count; i++)
    api.tunnels.set(String(i), {
      id: String(i),
      name: "name-" + i,
      status: "healthy",
      connections: [{}],
    });
  const now = await db.prepare("SELECT unixepoch() AS t").first("t");
  return (id, hours) => {
    const since = now - hours * 3600;
    Object.assign(api.tunnels.get(String(id)), {
      status: "down",
      connections: [],
      conns_inactive_at: new Date(since * 1000).toISOString(),
    });
    return since;
  };
}

run(
  "ten ineligible D1 candidates defer the claim, then give the next batch a turn",
  async ({ call, api, db }) => {
    const down = await seedMachines(db, api, 11);
    down(11, 96);
    api.tunnels.set("external", {
      id: "external",
      name: "external",
      status: "down",
      conns_inactive_at: "2019-01-01T00:00:00Z",
    });
    api.otherTunnels = 988;
    const checked = [];
    api.onRead = async (row) => {
      checked.push(row.id);
    };
    const wait = await call("claim");
    NodeAssert.equal(wait.status, "full");
    NodeAssert.equal(wait.retry, "60");
    NodeAssert.deepEqual(
      checked,
      Array.from({ length: 10 }, (_, index) => String(index + 1)),
    );
    NodeAssert.equal(api.writes.length, 0);
    NodeAssert.equal((await call("claim")).status, "ready");
    NodeAssert.ok(!api.tunnels.has("11") && api.tunnels.has("external"));
  },
);

run(
  "a rate limit on an individual candidate prevents a repeat lookup without pausing other claims",
  async ({ api, db, call }) => {
    await seedMachines(db, api, 1);
    api.otherTunnels = 999;
    const base = api.handle;
    let failures = 0;
    api.handle = async (req) => {
      if (detailId(req) !== "1") return base(req);
      failures++;
      return new Response(null, { status: 429, headers: { "retry-after": "900" } });
    };
    for (let i = 0; i < 2; i++) NodeAssert.equal((await call("claim")).status, "full");
    NodeAssert.equal(failures, 1);
    NodeAssert.equal(api.writes.length, 0);
    api.otherTunnels--;
    NodeAssert.equal((await call("claim")).status, "ready");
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
  run(
    "unrelated account list cannot affect D1 recovery: " + change,
    async ({ call, register, send, db, api }) => {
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
      api.otherDns = 198;
      const base = api.handle;
      // The quota response is only a sample. It cannot identify which D1 rows are offline.
      const samples = {
        shrinks: [[recent, oldest], [recent]],
        "duplicate id": [[recent, { ...recent, name: "other" }]],
        "duplicate name": [[recent, { ...recent, id: "other" }]],
        "empty last": [[recent], []],
        "short last": [[recent]],
        recovers: [[], [recent]],
      }[change];
      let reads = 0;
      api.handle = async (req) => {
        const url = new URL(req.url);
        if (
          req.method !== "GET" ||
          !url.pathname.endsWith("/cfd_tunnel") ||
          url.searchParams.has("name")
        )
          return base(req);
        NodeAssert.equal(url.searchParams.has("page"), false);
        const reply = await base(req);
        const data = await reply.json();
        data.result = samples[Math.min(reads++, samples.length - 1)];
        return Response.json(data);
      };
      const newcomer = await send(c.request(request("claim", 0, 5773)));
      NodeAssert.equal(newcomer.status, "ready");
      NodeAssert.equal(reads, 2);
      NodeAssert.ok(api.tunnels.has(recent.id) && !api.tunnels.has(oldest.id));
    },
  );
}

run(
  "135 slots with a stale but connected desktop still admit desktop 136",
  async ({ db, api, call }) => {
    await seedMachines(db, api, 135);
    await db.prepare("UPDATE allocations SET renewed=unixepoch() WHERE environment!='1'").run();
    NodeAssert.equal((await call("claim")).status, "ready");
    NodeAssert.equal(api.tunnels.size, 136);
    NodeAssert.equal(
      await db.prepare("SELECT COUNT(*) AS n FROM allocations WHERE state='ready'").first("n"),
      136,
    );
    NodeAssert.ok(api.tunnels.has("1"));
    const first = await db
      .prepare("SELECT renewed,last_alive FROM allocations WHERE environment='1'")
      .first();
    NodeAssert.equal(first.renewed, 1);
    NodeAssert.equal(first.last_alive, first.renewed);
  },
);

for (const condition of ["connected", "disconnected two hours ago", "missing at provider"]) {
  run(
    "full quota reaches machine 71 despite 70 machines " + condition,
    async ({ db, api, call }) => {
      const down = await seedMachines(db, api, 71);
      for (let i = 1; i <= 70; i++) {
        if (condition === "disconnected two hours ago") down(i, 2);
        if (condition === "missing at provider") api.tunnels.delete(String(i));
      }
      down(71, 96);
      api.otherTunnels = 1000 - api.tunnels.size;
      const attempts = [];
      for (const wait of [0, 61, 61, 61, 61, 81, 161, 301]) {
        if (wait)
          await db
            .prepare("UPDATE allocations SET reap_after=max(0,reap_after-?)")
            .bind(wait)
            .run();
        attempts.push((await call("claim")).status);
      }
      NodeAssert.deepEqual(attempts, [...Array(7).fill("full"), "ready"]);
      NodeAssert.ok(!api.tunnels.has("71"));
      NodeAssert.equal(api.tunnels.size + api.otherTunnels, 1000);
      NodeAssert.equal(api.writes.filter((action) => action === "PATCH cfd_tunnel").length, 1);
    },
  );
}

run(
  "previously observed disconnects rank machine 11 ahead of machine 1 across batches",
  async ({ db, api, call, register, send }) => {
    const down = await seedMachines(db, api, 12);
    api.otherTunnels = 988;
    const recent = down(1, 48),
      oldest = down(11, 96);
    // Two even older machines consume the first two reclaims while 1 and 11 are observed.
    down(2, 168);
    down(12, 192);
    const next = async () => send((await register()).request(request("claim")));
    NodeAssert.equal((await call("claim")).status, "ready");
    NodeAssert.ok(!api.tunnels.has("2"));
    NodeAssert.equal((await next()).status, "ready");
    NodeAssert.ok(!api.tunnels.has("12") && api.tunnels.has("1") && api.tunnels.has("11"));
    const known = await db
      .prepare(
        "SELECT environment,last_alive FROM allocations WHERE environment IN ('1','11') ORDER BY last_alive",
      )
      .all();
    NodeAssert.deepEqual(known.results, [
      { environment: "11", last_alive: oldest },
      { environment: "1", last_alive: recent },
    ]);
    const checked = [];
    api.onRead = async (row) => {
      checked.push(row.id);
    };
    NodeAssert.equal((await next()).status, "ready");
    NodeAssert.equal(checked[0], "11");
    NodeAssert.ok(!api.tunnels.has("11") && api.tunnels.has("1"));
  },
);

test("0003 backfills every allocation from renewal and preserves pending release checkpoints", async (t) => {
  const { db, upgrade, mf } = await fixture(undefined, 2);
  t.onTestFinished(() => mf.dispose());
  await db
    .prepare(
      "INSERT INTO invites(digest,environment,fingerprint) VALUES(1,1,1),(2,2,2),(3,3,3),(4,4,4)",
    )
    .run();
  await db
    .prepare(
      "INSERT INTO allocations(environment,generation,state,hostname,name,port,renewed) SELECT environment,0,'ready',environment,environment,1,CAST(environment AS INTEGER) FROM invites",
    )
    .run();
  await db
    .prepare(`UPDATE allocations SET reap_after=600,
   state=CASE environment WHEN '2' THEN 'pending' WHEN '3' THEN 'releasing' WHEN '4' THEN 'released' ELSE 'ready' END,
   step=CASE environment WHEN '3' THEN -1 ELSE 0 END`)
    .run();
  await upgrade(3);
  const rows = await db
    .prepare(
      "SELECT state,step,renewed,last_alive,reap_after FROM allocations ORDER BY environment",
    )
    .all();
  NodeAssert.deepEqual(
    rows.results.map((r) => [r.state, r.step, r.renewed, r.last_alive, r.reap_after]),
    [
      ["ready", 0, 1, 1, 0],
      ["pending", 0, 2, 2, 0],
      ["releasing", -1, 3, 3, 600],
      ["released", 0, 4, 4, 600],
    ],
  );
  await db.prepare("UPDATE allocations SET renewed=5 WHERE environment='1'").run();
  NodeAssert.equal(
    await db
      .prepare("SELECT last_alive FROM allocations WHERE environment='1'")
      .first("last_alive"),
    5,
  );
});

run(
  "an older provider timestamp cannot outrank a more recent desktop renewal",
  async ({ call, api, db }) => {
    const down = await seedMachines(db, api, 2);
    api.otherTunnels = 998;
    down(1, 120);
    const renewed = await db
      .prepare(
        "UPDATE allocations SET renewed=unixepoch()-36*3600 WHERE environment='1' RETURNING renewed",
      )
      .first("renewed");
    down(2, 48);
    NodeAssert.equal((await call("claim")).status, "ready");
    NodeAssert.ok(api.tunnels.has("1") && !api.tunnels.has("2"));
    NodeAssert.equal(
      await db
        .prepare("SELECT last_alive FROM allocations WHERE environment='1'")
        .first("last_alive"),
      renewed,
    );
  },
);

run(
  "recent disconnects and live connections remain protected when later reports are older",
  async ({ call, api, db }) => {
    const down = await seedMachines(db, api, 2);
    api.otherTunnels = 998;
    const recent = down(1, 2);
    down(2, 30);
    api.tunnels.get("2").connections = [{}];
    const start = await db.prepare("SELECT unixepoch() AS t").first("t");
    NodeAssert.equal((await call("claim")).status, "full");
    const rows = await db.prepare("SELECT last_alive FROM allocations ORDER BY environment").all();
    NodeAssert.equal(rows.results[0].last_alive, recent);
    NodeAssert.ok(rows.results[1].last_alive >= start);
    down(1, 90);
    down(2, 90);
    const reads = [];
    api.onRead = async (t) => {
      reads.push(t.id);
    };
    NodeAssert.equal((await call("claim")).status, "full");
    NodeAssert.deepEqual(reads, []);
    NodeAssert.equal(api.writes.length, 0);
  },
);

run("the oldest confirmed heartbeat wins even for an unused tunnel", async ({ call, api, db }) => {
  const down = await seedMachines(db, api, 2);
  api.otherTunnels = 998;
  Object.assign(api.tunnels.get("1"), {
    status: "inactive",
    connections: [],
    created_at: "2020-01-01T00:00:00Z",
  });
  down(2, 48);
  await db
    .prepare(
      "UPDATE allocations SET renewed=unixepoch()-CASE environment WHEN '1' THEN 72 ELSE 96 END*3600",
    )
    .run();
  NodeAssert.equal((await call("claim")).status, "ready");
  NodeAssert.ok(!api.tunnels.has("1") && api.tunnels.has("2"));
});

for (const [broken, eligible, status] of [
  ["149", "150", 403],
  ["150", "149", 403],
  ["149", "150", 503],
]) {
  run(
    `persistent candidate ${status} on machine ${broken} cannot block machine ${eligible} at 150/150`,
    async ({ db, api, call }) => {
      const down = await seedMachines(db, api, 150);
      await db
        .prepare(
          "UPDATE allocations SET renewed=unixepoch() WHERE environment NOT IN ('149','150')",
        )
        .run();
      down(eligible, 96);
      const base = api.handle;
      let faults = 0;
      api.handle = async (req) => {
        if (detailId(req) === broken) {
          faults++;
          return new Response(null, { status });
        }
        return base(req);
      };
      NodeAssert.equal((await call("claim")).status, "ready");
      NodeAssert.equal(faults, 1);
      NodeAssert.ok(api.tunnels.has(broken) && !api.tunnels.has(eligible));
      NodeAssert.equal(api.tunnels.size, 150);
      NodeAssert.deepEqual(
        await db
          .prepare("SELECT state,observed_alive,last_alive FROM allocations WHERE environment=?")
          .bind(broken)
          .first(),
        { state: "ready", observed_alive: 0, last_alive: Number(broken) },
      );
    },
  );
}

run(
  "candidate cooldown increases up to two hours and clears on a successful check",
  async ({ db, api, call }) => {
    const down = await seedMachines(db, api, 1);
    api.otherTunnels = 999;
    const base = api.handle;
    api.handle = async (req) =>
      new URL(req.url).pathname.endsWith("/cfd_tunnel/1")
        ? new Response(null, { status: 403 })
        : base(req);
    const clock = () => db.prepare("SELECT unixepoch() AS t").first("t");
    for (const delay of [600, 1800, 7200, 7200]) {
      const start = await clock();
      NodeAssert.equal((await call("claim")).status, "full");
      const until = await db
        .prepare("SELECT inspect_after FROM allocations WHERE environment='1'")
        .first("inspect_after");
      NodeAssert.ok(until >= start + delay && until <= (await clock()) + delay);
      NodeAssert.equal((await call("claim")).status, "full");
      await db
        .prepare("UPDATE allocations SET inspect_after=unixepoch() WHERE environment='1'")
        .run();
    }
    api.handle = base;
    const recent = down(1, 2);
    NodeAssert.equal((await call("claim")).status, "full");
    NodeAssert.deepEqual(
      await db
        .prepare(
          "SELECT last_alive,inspect_after,inspect_failures FROM allocations WHERE environment='1'",
        )
        .first(),
      { last_alive: recent, inspect_after: 0, inspect_failures: 0 },
    );
    NodeAssert.equal(api.writes.length, 0);
  },
);

for (const [faults, retry] of [
  [9, 900],
  [2, 7200],
]) {
  run(
    `${faults} persistent 503s with Retry-After ${retry}s cannot block machine 150 in the same claim`,
    async ({ db, api, call }) => {
      const down = await seedMachines(db, api, 150);
      await db
        .prepare("UPDATE allocations SET renewed=unixepoch() WHERE CAST(environment AS INTEGER)<?")
        .bind(150 - faults)
        .run();
      down(150, 96);
      const start = await db.prepare("SELECT unixepoch() AS t").first("t");
      const base = api.handle;
      const checked = [];
      api.handle = async (req) => {
        const id = detailId(req);
        if (id) {
          checked.push(id);
          if (id !== "150")
            return new Response(null, { status: 503, headers: { "retry-after": String(retry) } });
        }
        return base(req);
      };
      NodeAssert.equal((await call("claim")).status, "ready");
      const failed = Array.from({ length: faults }, (_, i) => String(150 - faults + i));
      NodeAssert.deepEqual(checked, [...failed, "150", "150"]);
      NodeAssert.ok(failed.every((id) => api.tunnels.has(id)) && !api.tunnels.has("150"));
      NodeAssert.equal(
        await db
          .prepare(
            "SELECT count(*) AS n FROM allocations WHERE inspect_failures=1 AND inspect_after>=? AND observed_alive=0 AND state='ready'",
          )
          .bind(start + retry)
          .first("n"),
        faults,
      );
      NodeAssert.equal(await db.prepare("SELECT resume FROM gate").first("resume"), 0);
    },
  );
}

function detailId(req) {
  return req.method === "GET"
    ? new URL(req.url).pathname.match(/\/cfd_tunnel\/(\d+)$/)?.[1]
    : undefined;
}

function denied(status, code) {
  return Response.json(
    { success: false, errors: [{ code }] },
    { status, headers: { "retry-after": "900" } },
  );
}

for (const [status, code] of [
  [429],
  [401],
  [403, 10002],
  [500],
  [403, 10000],
  [403, "9109"],
  [403, 7403],
  [400, 10002],
  [200, 10000],
]) {
  run(
    `must progress at full capacity despite a persistent detail error ${status}${code ? "/" + code : ""}`,
    async ({ db, api, call }) => {
      const down = await seedMachines(db, api, 2);
      api.otherTunnels = 998;
      down(1, 96);
      const start = await db.prepare("SELECT unixepoch() AS t").first("t");
      await db
        .prepare("UPDATE allocations SET renewed=? WHERE environment='2'")
        .bind(start - 48 * 3600)
        .run();
      const base = api.handle;
      const checked = [];
      api.handle = async (req) => {
        const id = detailId(req);
        if (id) checked.push(id);
        return id === "2" ? denied(status, code) : base(req);
      };
      NodeAssert.equal((await call("claim")).status, "ready");
      NodeAssert.deepEqual(checked, ["1", "2", "1"]);
      NodeAssert.ok(!api.tunnels.has("1") && api.tunnels.has("2"));
      const row = await db
        .prepare("SELECT state,inspect_after,observed_alive FROM allocations WHERE environment='2'")
        .first();
      NodeAssert.equal(row.state, "ready");
      NodeAssert.ok(row.inspect_after >= start + 900);
      NodeAssert.equal(row.observed_alive, 0);
      NodeAssert.equal(await db.prepare("SELECT resume FROM gate").first("resume"), 0);
    },
  );
}

for (const [status, code] of [[403, 10000], [500]]) {
  run(
    `free slot at 900/1000 admits the next computer without querying a broken ${status} tunnel`,
    async ({ db, api, call, register, send }) => {
      await call("claim");
      const [old] = api.tunnels.values();
      await db.prepare("UPDATE allocations SET renewed=unixepoch()-48*3600").run();
      api.otherTunnels = 899;
      const base = api.handle;
      let reads = 0;
      api.handle = async (req) => {
        if (new URL(req.url).pathname.endsWith("/" + old.id)) {
          reads++;
          return denied(status, code);
        }
        return base(req);
      };
      const next = await register();
      NodeAssert.equal((await send(next.request(request("claim")))).status, "ready");
      NodeAssert.equal(reads, 0);
      NodeAssert.equal(api.tunnels.size, 2);
      NodeAssert.ok(api.tunnels.has(old.id) && !old.rotated && !old.disconnected);
    },
  );
}

run(
  "a returning owner's failed lookup does not pause unrelated claims",
  async ({ call, api, register, send }) => {
    NodeAssert.equal((await call("claim")).status, "ready");
    const [old] = api.tunnels.values();
    const base = api.handle;
    api.handle = async (req) =>
      new URL(req.url).pathname.endsWith("/" + old.id) ? denied(503) : base(req);
    const result = await call("claim");
    NodeAssert.equal(result.status, "upstream-unavailable");
    NodeAssert.equal(result.retry, "900");
    const next = await register();
    NodeAssert.equal((await send(next.request(request("claim")))).status, "ready");
    NodeAssert.ok(api.tunnels.has(old.id) && !old.rotated);
  },
);

for (const fault of ["HTTP 500", "malformed connections"]) {
  run(
    `a recheck failure (${fault}) preserves the first tunnel and allows the next eligible one`,
    async ({ db, api, call }) => {
      const down = await seedMachines(db, api, 2);
      api.otherTunnels = 998;
      down(1, 120);
      down(2, 96);
      const start = await db.prepare("SELECT unixepoch() AS t").first("t");
      const base = api.handle;
      const checked = [];
      api.handle = async (req) => {
        const id = detailId(req);
        if (id) checked.push(id);
        if (id !== "1" || checked.length === 1) return base(req);
        if (fault === "HTTP 500") return denied(500);
        return Response.json(
          { success: true, result: { ...api.tunnels.get(id), connections: { invalid: true } } },
          { headers: { "retry-after": "900" } },
        );
      };
      NodeAssert.equal((await call("claim")).status, "ready");
      NodeAssert.deepEqual(checked, ["1", "2", "1", "2"]);
      const first = api.tunnels.get("1");
      NodeAssert.ok(first && !first.rotated && !first.disconnected && !api.tunnels.has("2"));
      const state = await db
        .prepare(
          "SELECT state,inspect_failures,inspect_after FROM allocations WHERE environment='1'",
        )
        .first();
      NodeAssert.equal(state.state, "ready");
      NodeAssert.equal(state.inspect_failures, 1);
      NodeAssert.ok(state.inspect_after >= start + 900);
    },
  );
}

run(
  "mixed candidate failures must allow progress both before and at every hard limit",
  async ({ db, api, call, register, send }) => {
    const next = await register();
    // Use a fixed seed so a failing mix can be replayed exactly.
    let seed = 0x6f1241;
    const pick = (n) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor((seed / 2 ** 32) * n);
    };
    const base = api.handle;
    for (let trial = 0; trial < 64; trial++) {
      await db.batch([
        db.prepare("DELETE FROM allocations"),
        db.prepare("DELETE FROM machines WHERE length(environment)<4"),
      ]);
      api.tunnels.clear();
      api.records.clear();
      api.writes.length = 0;
      const count = 6 + pick(35);
      const limit = ["product", "dns", "tunnel"][trial % 3];
      const down = await seedMachines(db, api, limit === "product" ? 149 : count);
      if (limit === "product")
        await db
          .prepare(
            "UPDATE allocations SET renewed=unixepoch() WHERE CAST(environment AS INTEGER)>?",
          )
          .bind(count)
          .run();
      const ids = Array.from({ length: count }, (_, i) => String(i + 1));
      const take = () => ids.splice(pick(ids.length), 1)[0];
      const target = take();
      down(target, 96);
      down(take(), 23);
      const live = take();
      down(live, 120);
      api.tunnels.get(live).connections = [{}];
      const foreign = take();
      down(foreign, 144);
      api.tunnels.get(foreign).name = "other-owner";
      take(); // Leave one healthy desktop in the mix.
      api.tunnels.set("external", {
        id: "external",
        name: "external",
        status: "down",
        connections: [],
        conns_inactive_at: "2020-01-01T00:00:00Z",
      });
      api.records.set("owned", {
        id: "owned",
        name: target,
        type: "CNAME",
        content: target + ".cfargotunnel.com",
        proxied: true,
        comment: "name-" + target,
      });
      api.otherDns = limit === "dns" ? 198 : 0;
      api.otherTunnels = limit === "tunnel" ? 999 - api.tunnels.size : 0;
      const statuses = [200, 400, 401, 403, 404, 408, 418, 429, 500, 502, 503, 504, "malformed"];
      const faults = new Map(ids.map((id) => [id, statuses[pick(statuses.length)]]));
      const protectedIds = [...api.tunnels.keys()].filter((id) => id !== target);
      const checked = [];
      api.handle = async (req) => {
        const id = detailId(req);
        if (id) checked.push(id);
        if (faults.has(id)) {
          const status = faults.get(id);
          return status === "malformed"
            ? new Response("not json")
            : denied(status, status % 2 ? 10000 : undefined);
        }
        return base(req);
      };
      const label = `trial ${trial}, ${limit}, eligible ${target}, ${faults.size} faults`;
      // Fill the last slot, then repeat with the very same fault set at the hard limit.
      NodeAssert.equal((await call("claim")).status, "ready", label);
      NodeAssert.deepEqual(checked, [], label);
      NodeAssert.ok(api.tunnels.has(target) && api.records.has("owned"), label);
      api.writes.length = 0;
      let opened = false;
      for (let attempt = 0; attempt < Math.ceil(count / 10); attempt++) {
        checked.length = 0;
        const { status } = await send(next.request(request("claim")));
        NodeAssert.ok(new Set(checked).size <= 10 && checked.length <= 11, label);
        for (const id of protectedIds) {
          const saved = api.tunnels.get(id);
          NodeAssert.ok(saved && !saved.rotated && !saved.disconnected, label);
        }
        if (status === "ready") {
          NodeAssert.equal(checked.filter((id) => id === target).length, 2, label);
          NodeAssert.ok(!api.tunnels.has(target) && !api.records.has("owned"), label);
          opened = true;
          break;
        }
        NodeAssert.equal(api.writes.length, 0, label);
        NodeAssert.equal(status, "full", label);
        NodeAssert.equal(checked.length, 10, label);
        // Even if every failed lookup is eligible for retry, unchecked machines must get a turn.
        await db.prepare("UPDATE allocations SET inspect_after=max(0,inspect_after-7201)").run();
      }
      NodeAssert.ok(opened, label);
    }
  },
);

for (const [status, code] of [
  [401],
  [403],
  [429],
  [500],
  [503],
  [403, 10000],
  [200, "9109"],
  [400, 7403],
  [400, 10002],
]) {
  run(
    `account capacity failure ${status}${code ? "/" + code : ""} stops before scanning any candidate`,
    async ({ db, api, call }) => {
      const down = await seedMachines(db, api, 1);
      down(1, 96);
      api.otherTunnels = 999;
      const base = api.handle;
      const paths = [];
      api.handle = async (req) => {
        const url = new URL(req.url);
        paths.push(url.pathname.split("/").at(-1));
        if (url.pathname.endsWith("/cfd_tunnel") && url.searchParams.has("per_page"))
          return Response.json(
            { success: false, errors: [{ code }] },
            { status, headers: { "retry-after": "900" } },
          );
        return base(req);
      };
      const first = await call("claim");
      NodeAssert.equal(first.status, "upstream-unavailable");
      NodeAssert.equal(first.retry, "900");
      NodeAssert.equal((await call("claim")).status, "busy");
      NodeAssert.deepEqual(paths, ["dns_records", "cfd_tunnel"]);
      NodeAssert.equal(api.writes.length, 0);
      NodeAssert.equal(
        await db.prepare("SELECT inspect_failures FROM allocations").first("inspect_failures"),
        0,
      );
    },
  );
}

run(
  "three ordinary 403s with two-hour waits cannot block an earlier eligible desktop",
  async ({ db, api, call }) => {
    const down = await seedMachines(db, api, 4);
    api.otherTunnels = 996;
    down(1, 96);
    const start = await db.prepare("SELECT unixepoch() AS t").first("t");
    await db
      .prepare("UPDATE allocations SET renewed=? WHERE environment!='1'")
      .bind(start - 48 * 3600)
      .run();
    const base = api.handle;
    const reads = [];
    api.handle = async (req) => {
      const id = detailId(req);
      if (id) {
        reads.push(id);
        if (id !== "1")
          return new Response(null, { status: 403, headers: { "retry-after": "7200" } });
      }
      return base(req);
    };
    NodeAssert.equal((await call("claim")).status, "ready");
    NodeAssert.deepEqual(reads, ["1", "2", "3", "4", "1"]);
    NodeAssert.ok(!api.tunnels.has("1") && ["2", "3", "4"].every((id) => api.tunnels.has(id)));
    NodeAssert.equal(
      await db
        .prepare(
          "SELECT count(*) AS n FROM allocations WHERE state='ready' AND inspect_failures=1 AND inspect_after>=? AND observed_alive=0",
        )
        .bind(start + 7200)
        .first("n"),
      3,
    );
    NodeAssert.equal(await db.prepare("SELECT resume FROM gate").first("resume"), 0);
  },
);

run(
  "candidate 403s without explicit auth codes stay local after the capacity check",
  async ({ db, api, call }) => {
    const codes = [null, "", "  ", false, undefined, "text", 5403, [10000], "1e4"];
    const down = await seedMachines(db, api, 10);
    api.otherTunnels = 990;
    down(10, 96);
    const base = api.handle;
    const reads = [];
    api.handle = async (req) => {
      const id = detailId(req);
      if (id) {
        reads.push(id);
        if (id !== "10")
          return Response.json(
            { errors: [{ code: codes[Number(id) - 1], message: "Authentication error" }] },
            { status: 403, headers: id === "5" ? { "www-authenticate": "Bearer" } : {} },
          );
      }
      return base(req);
    };
    NodeAssert.equal((await call("claim")).status, "ready");
    NodeAssert.deepEqual(reads, ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "10"]);
    NodeAssert.equal(
      await db
        .prepare("SELECT count(*) AS n FROM allocations WHERE state='ready' AND inspect_failures=1")
        .first("n"),
      9,
    );
    NodeAssert.ok(!api.tunnels.has("10"));
  },
);

run(
  "when a cooldown cannot be saved the global pause preserves Retry-After",
  async ({ db, api, call }) => {
    const down = await seedMachines(db, api, 150);
    await db
      .prepare("UPDATE allocations SET renewed=unixepoch() WHERE environment NOT IN ('149','150')")
      .run();
    down(150, 96);
    const base = api.handle;
    let calls = 0;
    api.handle = async (req) => {
      calls++;
      return detailId(req) === "149"
        ? new Response(null, { status: 503, headers: { "retry-after": "900" } })
        : base(req);
    };
    await db
      .prepare(
        "CREATE TRIGGER interrupted BEFORE UPDATE OF inspect_after ON allocations WHEN NEW.inspect_after>0 BEGIN SELECT RAISE(ABORT,'interrupted'); END",
      )
      .run();
    const first = await call("claim");
    const before = calls;
    await db.prepare("DROP TRIGGER interrupted").run();
    const next = await call("claim");
    NodeAssert.equal(first.retry, "900");
    NodeAssert.equal(first.status, "upstream-unavailable");
    NodeAssert.equal(next.status, "busy");
    NodeAssert.equal(calls, before);
    NodeAssert.equal(api.writes.length, 0);
    NodeAssert.ok(api.tunnels.has("149") && api.tunnels.has("150"));
    await db.prepare("UPDATE gate SET resume=resume-900").run();
    NodeAssert.equal((await call("claim")).status, "ready");
    NodeAssert.ok(api.tunnels.has("149") && !api.tunnels.has("150"));
  },
);

test("0004 keeps ownership and release progress but grants no access to legacy machines", async (t) => {
  const { db, mf, api, send, upgrade, cron } = await fixture(undefined, 3);
  t.onTestFinished(() => mf.dispose());
  const a = machine("a");
  await db.batch([
    db
      .prepare(
        "INSERT INTO invites(digest,environment,fingerprint) VALUES ('1','a',?),('2','b','b'),('3','c','c'),('4','d','d'),('5','e','e'),('unused',NULL,NULL)",
      )
      .bind(a.fingerprint),
    db.prepare(`INSERT INTO allocations(environment,generation,state,hostname,name,tunnel,dns,port,renewed,step,pending_from,reap_after,observed_alive,inspect_after,inspect_failures)
      SELECT environment,7,CASE environment WHEN 'a' THEN 'ready' WHEN 'b' THEN 'released' WHEN 'c' THEN 'pending' ELSE 'releasing' END,
        environment||'.test','owner-'||environment,environment,environment,3773,11,
        CASE environment WHEN 'b' THEN 4 WHEN 'd' THEN 2 WHEN 'e' THEN -1 ELSE 0 END,
        6,10,15,70,2 FROM invites WHERE environment IS NOT NULL`),
    db.prepare("INSERT INTO reserved_hosts SELECT hostname FROM allocations"),
    db
      .prepare("INSERT INTO proofs VALUES(?, 'repeat-0123456789abcdef',unixepoch()+200)")
      .bind(a.fingerprint),
  ]);
  const identity = `SELECT environment,generation,state,hostname,name,tunnel,dns,port,renewed,pending_from,last_alive,observed_alive,inspect_after,inspect_failures FROM allocations ORDER BY environment`;
  const before = (await db.prepare(identity).all()).results;
  await upgrade();
  NodeAssert.deepEqual((await db.prepare("PRAGMA foreign_key_check").all()).results, []);
  NodeAssert.deepEqual((await db.prepare(identity).all()).results, before);
  NodeAssert.equal(await db.prepare("SELECT count(*) n FROM machines").first("n"), 5);
  NodeAssert.equal(
    await db.prepare("SELECT count(*) n FROM sqlite_master WHERE name='invites'").first("n"),
    0,
  );
  NodeAssert.equal(
    await db
      .prepare("SELECT count(*) n FROM allocations WHERE access_until IS NOT NULL")
      .first("n"),
    0,
  );
  NodeAssert.deepEqual(
    (
      await db
        .prepare(
          "SELECT step,reap_after FROM allocations WHERE state='releasing' ORDER BY environment",
        )
        .all()
    ).results,
    [
      { step: 2, reap_after: 10 },
      { step: 0, reap_after: 0 },
    ],
  );
  NodeAssert.equal(
    (await send(a.request({ action: "register" }, { jti: "repeat-0123456789abcdef" }))).status,
    "replayed",
  );
  NodeAssert.equal(
    (await send(a.request({ action: "register", invite: "unused" }, {}, null))).code,
    400,
  );
  NodeAssert.equal((await send(a.request(request("claim", 7), {}, null))).code, 401);
  NodeAssert.equal(
    (await send(machine("a").request({ action: "register" }))).status,
    "device-mismatch",
  );
  const lookup = await send(a.request({ action: "register", purpose: "release" }));
  NodeAssert.equal(lookup.leaseId, "owner-a");
  NodeAssert.equal(await db.prepare("SELECT count(*) n FROM account_bindings").first("n"), 0);
  api.tunnels.set("a", { id: "a", name: "owner-a", status: "healthy", connections: [{}] });
  await cron();
  NodeAssert.equal(api.tunnels.size, 0);
  NodeAssert.equal(
    await db.prepare("SELECT count(*) n FROM allocations WHERE state='released'").first("n"),
    5,
  );
  const known = await send(a.request({ action: "register" }));
  NodeAssert.equal(known.generation, 8);
  NodeAssert.equal((await send(a.request(request("claim", 8)))).hostname, "a.test");
  NodeAssert.equal(await db.prepare("SELECT count(*) n FROM reserved_hosts").first("n"), 5);
});

run(
  "higher binding fences an in-flight renewal before disconnect and retries the interrupted switch",
  async ({ a, send, call, api, db }) => {
    const original = await call("claim");
    const [old] = api.tunnels.values();
    const delayed = a.request(request("renew"));
    const b = machine("new-host", a.account, 2);
    const enroll = { action: "register" };
    const handle = api.handle;
    let late;
    api.handle = async (req) => {
      if (!late && req.method === "DELETE" && new URL(req.url).pathname.endsWith("/connections")) {
        late = await send(delayed);
        api.fail = 503;
      }
      return handle(req);
    };
    const [racing, switching] = await Promise.all([call("renew"), send(b.request(enroll))]);
    NodeAssert.ok(["renewed", "binding-superseded"].includes(racing.status));
    NodeAssert.equal(switching.code, 503);
    NodeAssert.equal(late.status, "binding-superseded");
    NodeAssert.equal(old.rotated, true);
    NodeAssert.equal(api.tunnels.size, 1);
    NodeAssert.equal(await db.prepare("SELECT step FROM allocations").first("step"), 1);
    NodeAssert.equal((await call("renew")).status, "binding-superseded");
    NodeAssert.equal((await send(a.request(enroll))).status, "binding-superseded");
    NodeAssert.equal((await send(a.request({ ...enroll, purpose: "release" }))).code, 200);
    NodeAssert.equal(
      (await send(machine("other", a.account, 2).request(enroll))).status,
      "device-mismatch",
    );
    const next = await send(b.request(request("claim")));
    NodeAssert.equal(next.status, "ready");
    NodeAssert.equal(old.disconnected, true);
    NodeAssert.equal(api.tunnels.size, 1);
    NodeAssert.equal(api.writes.filter((v) => v === "PATCH cfd_tunnel").length, 1);
    NodeAssert.ok(
      api.writes.indexOf("DELETE cfd_tunnel") < api.writes.lastIndexOf("POST cfd_tunnel"),
    );
    NodeAssert.equal((await call("claim")).status, "binding-superseded");
    NodeAssert.equal((await send(b.request(request("release")))).status, "released");
    NodeAssert.equal((await call("renew")).status, "binding-superseded");
    const back = a.entitlement({ bindingVersion: 3 });
    NodeAssert.equal(
      (await send(a.request(request("claim", 1), {}, back))).hostname,
      original.hostname,
    );
    NodeAssert.equal((await send(b.request(request("renew")))).status, "binding-superseded");
  },
);

run(
  "a direct higher-version claim closes pending work and keeps the highest binding even when full",
  async ({ a, register, send, call, api, db }) => {
    const b = await register();
    api.wrong = true;
    NodeAssert.equal((await call("claim")).status, "configuration-mismatch");
    api.wrong = false;
    api.otherDns = 200;
    const next = b.entitlement({ sub: a.account, bindingVersion: 2 });
    NodeAssert.equal((await send(b.request(request("claim"), {}, next))).status, "full");
    NodeAssert.equal(api.tunnels.size, 0);
    NodeAssert.equal((await call("claim")).status, "binding-superseded");
    NodeAssert.equal(
      await db.prepare("SELECT close_reason FROM allocations").first("close_reason"),
      "superseded",
    );
    api.otherDns = 0;
    NodeAssert.equal((await send(b.request(request("claim"), {}, next))).status, "ready");
    NodeAssert.equal((await send(b.request(request("claim")))).status, "device-mismatch");
    NodeAssert.equal((await send(b.request(request("release")))).status, "released");
  },
);

run(
  "an online line expires without a heartbeat grace period and returns on its own address",
  async ({ call, db, api, cron, a, send }) => {
    const first = await call("claim");
    const [old] = api.tunnels.values();
    Object.assign(old, { status: "healthy", connections: [{}] });
    await db.prepare("UPDATE allocations SET access_until=unixepoch()").run();
    NodeAssert.equal((await call("renew")).status, "stale-generation");
    await cron();
    NodeAssert.ok(old.disconnected && old.rotated);
    NodeAssert.equal(api.tunnels.size + api.records.size, 0);
    NodeAssert.equal((await call("claim")).status, "stale-generation");
    NodeAssert.equal((await call("claim", 1)).hostname, first.hostname);
    const lookup = await send(a.request({ action: "register", purpose: "release" }));
    NodeAssert.equal(lookup.generation, 1);
    NodeAssert.ok(lookup.leaseId);
    NodeAssert.equal((await call("release", 1)).status, "released");
  },
);

run(
  "a stale expiry batch skips renewed deadlines and replacement generations",
  async ({ api, db, cron, send, register, call }) => {
    await call("claim");
    const b = await register(),
      c = await register();
    await send(b.request(request("claim", 0, 4773)));
    await send(c.request(request("claim", 0, 5773)));
    await db.prepare("UPDATE allocations SET access_until=port").run();
    const [old, renewed, replaced] = api.tunnels.values();
    let renewal;
    api.onRead = async (row) => {
      if (row.id !== old.id) return;
      // Simulate a committed extension after the list snapshot, before its per-row compare-and-set.
      await db
        .prepare(
          "UPDATE allocations SET access_until=unixepoch()+60,generation=CASE port WHEN 5773 THEN 1 ELSE generation END WHERE port!=3773",
        )
        .run();
      renewal = await send(b.request(request("renew")));
    };
    await cron();
    NodeAssert.equal(renewal.status, "renewed");
    NodeAssert.ok(old.disconnected && !renewed.rotated && !replaced.rotated);
    NodeAssert.equal(api.tunnels.size, 2);
    NodeAssert.equal((await send(c.request(request("renew", 1)))).status, "renewed");
  },
);

run(
  "expiry drains multiple batches past a failed online line, retries it and observes account backoff",
  async ({ db, api, cron }) => {
    await seedMachines(db, api, 5);
    await db.prepare("UPDATE allocations SET access_until=renewed").run();
    api.fail = 503;
    await cron();
    NodeAssert.deepEqual([...api.tunnels.keys()], ["1"]);
    const failed = await db
      .prepare(
        "SELECT state,reap_after>unixepoch() AS delayed FROM allocations WHERE environment='1'",
      )
      .first();
    NodeAssert.deepEqual(failed, { state: "releasing", delayed: 1 });
    await db.prepare("UPDATE allocations SET reap_after=0").run();
    api.fail = 429;
    await cron();
    NodeAssert.equal(
      await db.prepare("SELECT resume>unixepoch() paused FROM gate").first("paused"),
      1,
    );
    const count = api.requests;
    await db.prepare("UPDATE allocations SET reap_after=0").run();
    await cron();
    NodeAssert.equal(api.requests, count);
    await db.prepare("UPDATE gate SET resume=0").run();
    await cron();
    NodeAssert.equal(api.tunnels.size, 0);
  },
);

run(
  "slot 151 recovers expired online capacity before looking for offline machines",
  async ({ db, api, call }) => {
    await seedMachines(db, api, 150);
    await db
      .prepare(
        "UPDATE allocations SET renewed=unixepoch(),access_until=CASE environment WHEN '150' THEN 1 ELSE access_until END",
      )
      .run();
    NodeAssert.equal((await call("claim")).status, "ready");
    NodeAssert.equal(api.tunnels.size, 150);
    NodeAssert.ok(!api.tunnels.has("150"));
  },
);

run(
  "a late connector response cannot commit ready under a newer account binding",
  async ({ api, db, call }) => {
    const handle = api.handle;
    api.handle = async (req) => {
      const response = await handle(req);
      if (new URL(req.url).pathname.endsWith("/token")) {
        await db.prepare("UPDATE account_bindings SET binding_version=binding_version+1").run();
      }
      return response;
    };
    NodeAssert.equal((await call("claim")).status, "binding-superseded");
    NodeAssert.equal(await db.prepare("SELECT state FROM allocations").first("state"), "pending");
    NodeAssert.equal((await call("renew")).status, "binding-superseded");
  },
);

run(
  "a computer whose environment changed but kept its key can move the account's line",
  async ({ a, send, call, api }) => {
    NodeAssert.equal((await call("claim")).status, "ready");
    const moved = (environmentId, version, input) =>
      a.request(
        input,
        { environmentId },
        a.entitlement({
          environmentId,
          deviceId: "device-" + environmentId,
          bindingVersion: version,
        }),
      );
    const register = { action: "register" };
    NodeAssert.equal((await send(moved("second", 2, register))).status, "registered");
    NodeAssert.equal((await send(moved("second", 2, request("claim")))).status, "ready");
    NodeAssert.equal((await send(moved("third", 3, register))).status, "registered");
    NodeAssert.equal((await send(moved("third", 3, request("claim")))).status, "ready");
    NodeAssert.equal(api.tunnels.size, 1);
    NodeAssert.equal((await call("renew")).status, "binding-superseded");
    NodeAssert.equal((await send(moved("second", 2, register))).status, "binding-superseded");
    // The environment still belongs to the key that enrolled it.
    NodeAssert.equal((await send(machine("third").request(register))).status, "device-mismatch");
  },
);

test("0005 lets a key enroll again without touching existing lines", async (t) => {
  const { db, mf, send, upgrade } = await fixture(undefined, 4);
  t.onTestFinished(() => mf.dispose());
  const a = machine("a");
  NodeAssert.equal((await send(a.request({ action: "register" }))).status, "registered");
  NodeAssert.equal((await send(a.request(request("claim")))).status, "ready");
  const moved = () =>
    a.request(
      { action: "register" },
      { environmentId: "b" },
      a.entitlement({ environmentId: "b", bindingVersion: 2 }),
    );
  NodeAssert.equal((await send(moved())).status, "device-mismatch");
  const rows = () =>
    Promise.all(
      ["machines", "account_bindings", "allocations"].map(
        async (table) => (await db.prepare("SELECT * FROM " + table).all()).results,
      ),
    );
  const before = await rows();
  NodeAssert.ok(before.every((table) => table.length === 1));
  await upgrade();
  NodeAssert.deepEqual(await rows(), before);
  NodeAssert.deepEqual((await db.prepare("PRAGMA foreign_key_check").all()).results, []);
  await NodeAssert.rejects(db.prepare("DELETE FROM machines").run(), /FOREIGN KEY/);
  NodeAssert.equal((await send(a.request(request("renew")))).status, "renewed");
  NodeAssert.equal((await send(moved())).status, "registered");
});
