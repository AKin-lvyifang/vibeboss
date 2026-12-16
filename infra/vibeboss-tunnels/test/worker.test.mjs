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
      "INSERT INTO allocations(environment,generation,state,hostname,name,port,renewed) SELECT environment,0,'ready',environment,environment,1,1 FROM invites WHERE length(environment)<4",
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
  "release racing replacement cannot delete a newer allocation or recycle its hostname",
  async ({ call, api }) => {
    const first = await call("claim");
    const [r, c] = await Promise.all([call("release"), call("claim")]);
    if (r.status === "busy") NodeAssert.equal((await call("release")).status, "released");
    else NodeAssert.ok(c.status === "busy" || c.code === 409 || c.code === 200);
    const second = await call("claim", 1);
    NodeAssert.equal(second.code, 200);
    NodeAssert.notEqual(first.hostname, second.hostname);
    NodeAssert.equal((await call("release", 0)).code, 409);
    NodeAssert.equal(api.tunnels.size, 1);
  },
);
run(
  "renewal after 14 days uses D1 only; expired leases are reaped in order",
  async ({ db, call, api, cron }) => {
    await call("claim");
    const age = () => db.prepare("UPDATE allocations SET renewed=unixepoch()-15*86400").run();
    await age();
    const n = api.requests;
    NodeAssert.equal((await call("renew")).status, "renewed");
    await cron();
    NodeAssert.equal(api.requests, n);
    NodeAssert.equal(api.tunnels.size, 1);
    await age();
    await cron();
    NodeAssert.deepEqual(api.writes.slice(-4), [
      "PATCH cfd_tunnel",
      "DELETE cfd_tunnel connections",
      "DELETE cfd_tunnel",
      "DELETE dns_records",
    ]);
    NodeAssert.equal(api.tunnels.size + api.records.size, 0);
  },
);
run("foreign DNS remains untouched and the issued hostname changes", async ({ api, call }) => {
  api.collision = true;
  const first = await call("claim");
  NodeAssert.equal(first.code, 200);
  NodeAssert.notEqual(first.hostname, api.records.get("outside").name);
  await call("release");
  NodeAssert.equal(api.records.size, 1);
  NodeAssert.ok(api.records.has("outside"));
});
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
  "reaper refuses a tunnel that no longer has the assigned name",
  async ({ db, call, api, cron }) => {
    await call("claim");
    const [tunnel] = api.tunnels.values();
    tunnel.name = "foreign";
    await db.prepare("UPDATE allocations SET renewed=0").run();
    const n = api.writes.length;
    await cron();
    NodeAssert.equal(api.writes.length, n);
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
    NodeAssert.notEqual(next.hostname, first.hostname);
    NodeAssert.equal((await call("release", 0)).code, 409);
    NodeAssert.equal(api.tunnels.size, 1);
  },
);
run(
  "two foreign expired tunnels cannot starve a third valid reclamation",
  async ({ db, a, register, send, api, cron }) => {
    const owners = [a, await register(), await register()];
    for (const [index, m] of owners.entries()) {
      NodeAssert.equal((await send(m.request(request("claim", 0, 4773 + index)))).status, "ready");
      await db
        .prepare("UPDATE allocations SET renewed=? WHERE environment=?")
        .bind(index + 1, m.environmentId)
        .run();
    }
    const [first, second, last] = api.tunnels.values();
    first.name = "foreign-a";
    second.name = "foreign-b";
    await cron();
    await cron();
    NodeAssert.equal(api.tunnels.has(last.id), false);
    NodeAssert.deepEqual([...api.tunnels.keys()], [first.id, second.id]);
    NodeAssert.equal(api.records.size, 2);
    NodeAssert.equal(
      await db.prepare("SELECT state FROM allocations WHERE port=4775").first("state"),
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
    NodeAssert.notEqual(replacement.hostname, first.hostname);
    NodeAssert.notEqual((await send(a.request({ action: "register" }))).leaseId, before.leaseId);
    const writes = api.writes.length;
    NodeAssert.equal((await send(delayed)).code, 409);
    NodeAssert.equal((await call("release", current.generation)).code, 409);
    NodeAssert.equal(api.writes.length, writes);
  },
);

run(
  "a sweep selected before a generation change cannot use the owner's pending release exception",
  async ({ call, api, db, cron }) => {
    await call("claim");
    await db.prepare("UPDATE allocations SET renewed=0").run();
    // Advance between the sweep's candidate read and its lock acquisition.
    await db
      .prepare(`CREATE TRIGGER advance_lease AFTER UPDATE OF owner ON gate WHEN NEW.owner IS NOT NULL
 BEGIN UPDATE allocations SET pending_from=generation,generation=generation+1,state='pending'; END`)
      .run();
    const writes = api.writes.length;
    await cron();
    NodeAssert.equal(await db.prepare("SELECT generation FROM allocations").first("generation"), 1);
    NodeAssert.equal(api.writes.length, writes);
    NodeAssert.equal(api.records.size, 1);
    NodeAssert.equal(api.tunnels.size, 1);
  },
);
