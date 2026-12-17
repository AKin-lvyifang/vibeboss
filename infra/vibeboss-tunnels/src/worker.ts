import type { D1Database } from "@cloudflare/workers-types";
import { tunnelPaths, type TunnelReply } from "../../../packages/contracts/src/vibebossTunnel.ts";
import { authenticate, Failure, now, type Settings } from "./auth.ts";
import { cloudflare, type Provider, type Tunnel } from "./cloudflare.ts";

const offlineSeconds = 86400;
const productLimit = 150;
type Allocation = {
  environment: string;
  generation: number;
  state: "pending" | "ready" | "releasing" | "released";
  hostname: string;
  name: string;
  tunnel: string | null;
  dns: string | null;
  port: number;
  renewed: number;
  step: number;
  pending_from: number | null;
};
function json(body: TunnelReply | { error: string }, status = 200, retry = 0) {
  return Response.json(body, {
    status,
    headers: { "cache-control": "no-store", ...(retry ? { "retry-after": String(retry) } : {}) },
  });
}
const conflict = () => new Failure(409, "stale-generation");
const read = (db: D1Database, environment: string) =>
  db.prepare("SELECT * FROM allocations WHERE environment=?").bind(environment).first<Allocation>();
const random = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
async function reserveHost(env: Settings) {
  const hostname = "vb-" + random() + "." + env.DOMAIN;
  await env.DB.prepare("INSERT INTO reserved_hosts VALUES(?)").bind(hostname).run();
  return hostname;
}

// Serialize scarce-resource mutations across isolates. Renewals never wait for provider I/O.
async function exclusive<T>(env: Settings, run: (api: Provider, owner: string) => Promise<T>) {
  const owner = random(),
    time = now();
  const acquired = await env.DB.prepare(
    "UPDATE gate SET owner=?,deadline=? WHERE id=1 AND deadline<=? AND resume<=?",
  )
    .bind(owner, time + 45, time, time)
    .run();
  if (!acquired.meta.changes) {
    const resume = await env.DB.prepare("SELECT resume FROM gate").first<number>("resume");
    throw new Failure(503, "busy", Math.max(2, (resume ?? 0) - time));
  }
  let resume = 0;
  try {
    return await run(cloudflare(env, owner), owner);
  } catch (error) {
    if (error instanceof Failure && error.message === "upstream-unavailable")
      resume = now() + error.retry;
    throw error;
  } finally {
    await env.DB.prepare("UPDATE gate SET deadline=0,owner=NULL,resume=? WHERE owner=?")
      .bind(resume, owner)
      .run();
  }
}
async function update(
  db: D1Database,
  row: Allocation,
  owner: string,
  patch: Partial<Allocation>,
  reclaim = false,
) {
  const next = { ...row, ...patch };
  const result = await db
    .prepare(`UPDATE allocations SET generation=?,state=?,hostname=?,tunnel=?,dns=?,port=?,renewed=?,step=?,pending_from=?
 WHERE environment=? AND generation=? AND state=? AND EXISTS (SELECT 1 FROM gate WHERE owner=? AND deadline>?)
 AND (?=0 OR renewed<=?)`)
    .bind(
      next.generation,
      next.state,
      next.hostname,
      next.tunnel,
      next.dns,
      next.port,
      next.renewed,
      next.step,
      next.pending_from,
      row.environment,
      row.generation,
      row.state,
      owner,
      now(),
      reclaim ? 1 : 0,
      now() - offlineSeconds,
    )
    .run();
  if (!result.meta.changes) throw conflict();
  return next;
}

function owns(
  record: {
    id: string;
    name: string;
    type: string;
    content: string;
    proxied: boolean;
    comment?: string;
  },
  row: Allocation,
) {
  return (
    record.proxied &&
    record.name === row.hostname &&
    record.type === "CNAME" &&
    record.content === row.tunnel + ".cfargotunnel.com" &&
    record.comment === row.name &&
    (!row.dns || row.dns === record.id)
  );
}

async function capacity(db: D1Database, api: Provider) {
  const count = await db
    .prepare("SELECT count(*) AS n FROM allocations WHERE state!='released'")
    .first<number>("n");
  if (count === null) throw new Failure(503, "capacity-unknown", 30);
  const provider = await api.capacity();
  return {
    full: count >= productLimit || provider.full,
    tight: count * 10 >= productLimit * 9 || provider.tight,
  };
}

// Called inside the claim lock. A live connector can outlast a failed renewal to the issuer.
async function reclaimOne(db: D1Database, api: Provider, owner: string) {
  const { results } = await db
    .prepare(`SELECT * FROM allocations
    WHERE state IN ('ready','pending') AND renewed<=? AND reap_after<=?
    ORDER BY renewed,environment LIMIT 4`)
    .bind(now() - offlineSeconds, now())
    .all<Allocation>();
  for (const row of results) {
    const tunnel = row.tunnel ? await api.getTunnel(row.tunnel) : await api.findTunnel(row.name);
    const disconnected =
      tunnel &&
      !tunnel.deleted_at &&
      tunnel.name === row.name &&
      (!row.tunnel || tunnel.id === row.tunnel) &&
      !tunnel.connections?.length &&
      (tunnel.status === "inactive" ||
        (tunnel.status === "down" &&
          tunnel.conns_inactive_at &&
          Date.parse(tunnel.conns_inactive_at) <= (now() - offlineSeconds) * 1000));
    if (!disconnected && !(row.state === "pending" && !row.tunnel && !tunnel)) {
      await db
        .prepare(
          "UPDATE allocations SET reap_after=? WHERE environment=? AND generation=? AND renewed=?",
        )
        .bind(now() + 600, row.environment, row.generation, row.renewed)
        .run();
      continue;
    }
    let closing;
    try {
      closing = await update(
        db,
        row,
        owner,
        { state: "releasing", tunnel: tunnel?.id ?? null, step: tunnel ? 0 : 3 },
        true,
      );
    } catch (error) {
      // A renewal can win the conditional transition to releasing.
      if (error instanceof Failure && error.message === "stale-generation") continue;
      throw error;
    }
    await finishRelease(db, api, owner, closing, tunnel);
    return true;
  }
  return false;
}

async function claim(
  env: Settings,
  api: Provider,
  owner: string,
  environment: string,
  generation: number,
  port: number,
): Promise<TunnelReply> {
  const db = env.DB;
  let row = await read(db, environment);
  if ((row?.generation ?? 0) !== generation) throw conflict();
  if (row?.state === "releasing") throw new Failure(503, "busy", 10);
  if (!row || row.state === "released") {
    if (row && (await api.findRecords(row.hostname)).length) throw new Failure(409, "dns-conflict");
    let space = await capacity(db, api);
    if (space.tight && (await reclaimOne(db, api, owner))) space = await capacity(db, api);
    if (space.full) throw new Failure(409, "full", 60);
    const host = row?.hostname ?? (await reserveHost(env));
    const inserted = await db
      .prepare(`INSERT INTO allocations(environment,generation,state,hostname,name,port,renewed)
    SELECT ?,?,'pending',?,?,?,? WHERE EXISTS(SELECT 1 FROM gate WHERE owner=? AND deadline>?)
    ON CONFLICT(environment) DO UPDATE SET state='pending',name=excluded.name,
    port=excluded.port,renewed=excluded.renewed,tunnel=NULL,dns=NULL,step=0,pending_from=NULL,reap_after=0
    WHERE allocations.state='released' AND allocations.generation=excluded.generation RETURNING *`)
      .bind(environment, generation, host, "vb-" + random(), port, now(), owner, now())
      .first<Allocation>();
    if (!inserted) throw conflict();
    row = inserted;
  } else if (row.state === "ready" || row.port !== port) {
    row = await update(db, row, owner, {
      state: "pending",
      generation: row.generation + (port === row.port ? 0 : 1),
      pending_from: port === row.port ? null : row.generation,
      port,
      renewed: now(),
    });
  } else {
    row = await update(db, row, owner, { renewed: now() });
  }
  const tunnel = row.tunnel
    ? await api.getTunnel(row.tunnel)
    : ((await api.findTunnel(row.name)) ?? (await api.create(row.name)));
  if (
    !tunnel ||
    tunnel.deleted_at ||
    tunnel.name !== row.name ||
    (row.tunnel && row.tunnel !== tunnel.id)
  )
    throw new Failure(409, "ownership-mismatch");
  if (!row.tunnel) row = await update(db, row, owner, { tunnel: tunnel.id });
  const records = await api.findRecords(row.hostname);
  const existing = records[0];
  let dns = existing?.id;
  if (existing && (records.length !== 1 || !owns(existing, row)))
    throw new Failure(409, "dns-conflict");
  await api.configure(tunnel.id, row.hostname, port);
  if (!dns) {
    dns = await api.publish(row.hostname, tunnel.id, row.name);
    const published = await api.findRecords(row.hostname);
    const record = published[0];
    if (published.length !== 1 || !record || !owns(record, { ...row, dns }))
      throw new Failure(409, "dns-conflict");
  }
  if (row.dns !== dns) row = await update(db, row, owner, { dns });
  const connectorToken = await api.token(tunnel.id);
  row = await update(db, row, owner, { state: "ready", pending_from: null, renewed: now() });
  return { status: "ready", generation: row.generation, hostname: row.hostname, connectorToken };
}
async function release(
  db: D1Database,
  api: Provider,
  owner: string,
  environment: string,
  generation: number,
  recovery = false,
): Promise<TunnelReply> {
  let row = await read(db, environment);
  if (!row || row.state === "released")
    return { status: "released", generation: row?.generation ?? 0 };
  // A failed change has no ready response. Only that in-flight change still accepts its prior version.
  const closingPending =
    !recovery &&
    (row.state === "pending" || row.state === "releasing") &&
    row.pending_from === generation;
  if (row.generation !== generation && !closingPending) throw conflict();
  if (recovery && row.state !== "releasing") throw conflict();
  if (row.state !== "releasing") row = await update(db, row, owner, { state: "releasing" });
  return finishRelease(db, api, owner, row);
}

async function finishRelease(
  db: D1Database,
  api: Provider,
  owner: string,
  row: Allocation,
  checked?: Tunnel | null,
): Promise<TunnelReply> {
  if (row.step < 3) {
    const tunnel =
      checked ?? (row.tunnel ? await api.getTunnel(row.tunnel) : await api.findTunnel(row.name));
    if (tunnel && !tunnel.deleted_at) {
      if (tunnel.name !== row.name || (row.tunnel && row.tunnel !== tunnel.id))
        throw new Failure(409, "ownership-mismatch");
      if (!row.tunnel) row = await update(db, row, owner, { tunnel: tunnel.id });
      if (row.step < 1) {
        await api.rotate(tunnel.id);
        row = await update(db, row, owner, { step: 1 });
      }
      if (row.step < 2) {
        await api.disconnect(tunnel.id);
        row = await update(db, row, owner, { step: 2 });
      }
      await api.remove(tunnel.id);
    }
    row = await update(db, row, owner, { step: 3 });
  }
  const records = await api.findRecords(row.hostname);
  for (const record of records) if (owns(record, row)) await api.unpublish(record.id);
  row = await update(db, row, owner, {
    state: "released",
    pending_from: null,
    generation: row.generation + 1,
    step: 4,
  });
  return { status: "released", generation: row.generation };
}

async function handle(req: Request, env: Settings): Promise<TunnelReply> {
  const url = new URL(req.url);
  if (
    req.method !== "POST" ||
    url.search ||
    !Object.values<string>(tunnelPaths).includes(url.pathname)
  )
    throw new Failure(404, "not-found");
  const { environment, input } = await authenticate(req, env);
  const db = env.DB;
  switch (input.action) {
    case "register": {
      const row = await read(db, environment);
      // The issuer generates a new random name per allocation and keeps it across port changes.
      return {
        status: "registered",
        generation: row?.generation ?? 0,
        ...(row && row.state !== "released" ? { leaseId: row.name } : {}),
      };
    }
    case "renew": {
      const result = await db
        .prepare(
          "UPDATE allocations SET renewed=? WHERE environment=? AND state='ready' AND generation=?",
        )
        .bind(now(), environment, input.generation)
        .run();
      if (!result.meta.changes) throw conflict();
      return { status: "renewed", generation: input.generation };
    }
    case "claim":
      return exclusive(env, (api, owner) =>
        claim(env, api, owner, environment, input.generation, input.port),
      );
    case "release":
      return exclusive(env, (api, owner) => release(db, api, owner, environment, input.generation));
  }
}

export default {
  async fetch(req: Request, env: Settings) {
    try {
      return json(await handle(req, env));
    } catch (error) {
      if (error instanceof Failure)
        return json({ error: error.message }, error.status, error.retry);
      if (error instanceof SyntaxError) return json({ error: "invalid-request" }, 400);
      return json({ error: "unavailable" }, 503, 10);
    }
  },
  async scheduled(_event: unknown, env: Settings) {
    const db = env.DB;
    await db.prepare("DELETE FROM proofs WHERE expires<?").bind(now()).run();
    const { results } = await db
      .prepare(`SELECT environment,generation FROM allocations WHERE reap_after<=? AND state='releasing'
      ORDER BY reap_after,renewed LIMIT 2`)
      .bind(now())
      .all<Allocation>();
    for (const row of results) {
      try {
        await exclusive(env, (api, owner) =>
          release(db, api, owner, row.environment, row.generation, true),
        );
      } catch (error) {
        const retry = error instanceof Failure ? error.retry : 0;
        await db
          .prepare(
            "UPDATE allocations SET reap_after=? WHERE environment=? AND generation=? AND state!='released'",
          )
          .bind(now() + Math.max(600, retry), row.environment, row.generation)
          .run();
      }
    }
  },
};
