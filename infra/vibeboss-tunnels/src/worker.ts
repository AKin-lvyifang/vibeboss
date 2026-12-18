import type { D1Database } from "@cloudflare/workers-types";
import {
  tunnelPaths,
  type TunnelReply,
  type TunnelEntitlement,
} from "../../../packages/contracts/src/vibebossTunnel.ts";
import { assertBinding, authorized, bindAccount, parameters, renew } from "./bindings.ts";
import { authenticate, Failure, now, type Settings } from "./auth.ts";
import {
  AccountUnavailable,
  CandidateUnavailable,
  cloudflare,
  type Provider,
  type Tunnel,
} from "./cloudflare.ts";

const offlineSeconds = 86400;
const productLimit = 150;
const candidateLimit = 10;
// Before rotation a pressure release is reversible. Persist its previous state so a retry after
// a Worker restart cannot confuse it with a user's unconditional close (step 0).
const reclaimReady = -1;
const reclaimPending = -2;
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
  last_alive: number;
  step: number;
  pending_from: number | null;
  account_id: string | null;
  binding_version: number | null;
  access_until: number | null;
  close_reason: string | null;
  reap_after: number;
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
    if (error instanceof AccountUnavailable) resume = now() + error.retry;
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
  guard?: "reclaim" | TunnelEntitlement,
) {
  const access = guard === "reclaim" ? undefined : guard;
  const next = { ...row, ...patch };
  const result = await db
    .prepare(`UPDATE allocations SET generation=?,state=?,hostname=?,tunnel=?,dns=?,port=?,renewed=max(renewed,?),step=?,pending_from=?,close_reason=?
 ${access ? ",access_until=max(access_until,?)" : ""}
 WHERE environment=? AND generation=? AND state=? AND EXISTS (SELECT 1 FROM gate WHERE owner=? AND deadline>unixepoch())
 ${guard === "reclaim" ? "AND last_alive<=?" : ""}
 ${access ? `AND account_id=? AND binding_version=? AND access_until>unixepoch() AND ${authorized}` : ""}`)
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
      next.close_reason,
      ...(access ? [access.exp] : []),
      row.environment,
      row.generation,
      row.state,
      owner,
      ...(guard === "reclaim" ? [now() - offlineSeconds] : []),
      ...(access ? [access.sub, access.bindingVersion, ...parameters(access)] : []),
    )
    .run();
  if (!result.meta.changes) {
    if (access) await assertBinding(db, access);
    throw conflict();
  }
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

type Needs = { slot: boolean; dns: boolean; tunnel: boolean };
async function atCapacity(db: D1Database, api: Provider, needs: Needs) {
  const count = await db
    .prepare("SELECT count(*) AS n FROM allocations WHERE state!='released'")
    .first<number>("n");
  if (count === null) throw new Failure(503, "capacity-unknown", 30);
  const providerFull = await api.atCapacity(needs);
  return providerFull || count + Number(needs.slot) > productLimit;
}

async function admit(db: D1Database, api: Provider, owner: string, needs: Needs) {
  if (!(await atCapacity(db, api, needs))) return;
  const expired = (await due(db, 1))[0];
  const freed = expired && (await expire(db, api, owner, expired));
  if ((!freed && !(await reclaimOne(db, api, owner))) || (await atCapacity(db, api, needs)))
    throw new Failure(409, "full", 60);
}

function observation(row: Allocation, tunnel: Tunnel | null | undefined) {
  if (!tunnel) {
    // A claim interrupted before creation can leave only a reserved product slot.
    return !row.tunnel && (row.state === "pending" || row.step === reclaimPending)
      ? { since: row.renewed, estimated: true }
      : undefined;
  }
  if (tunnel.deleted_at || tunnel.name !== row.name || (row.tunnel && row.tunnel !== tunnel.id))
    return;
  if (tunnel.connections?.length || tunnel.status === "healthy" || tunnel.status === "degraded")
    return { online: true };
  if (tunnel.status !== "inactive" && tunnel.status !== "down") return;
  if (!tunnel.conns_inactive_at) {
    if (tunnel.status !== "inactive") return;
    // Creation bounds a never-connected tunnel's age but does not confirm a connection.
    const since = tunnel.created_at ? Date.parse(tunnel.created_at) / 1000 : row.renewed;
    if (since <= now() - offlineSeconds) return { since, estimated: true };
    return;
  }
  const since = Date.parse(tunnel.conns_inactive_at) / 1000;
  if (Number.isFinite(since) && since < now() + 1) return { since, estimated: false };
}

// Record both the initial inspection and the last check, including a return to service.
// A missing or foreign tunnel is inconclusive: rotate it behind known rows without inventing activity.
async function inspect(db: D1Database, api: Provider, owner: string, row: Allocation) {
  let tunnel;
  try {
    tunnel = row.tunnel
      ? await api.getTunnel(row.tunnel, "candidate")
      : await api.findTunnel(row.name, "candidate");
  } catch (error) {
    if (!(error instanceof CandidateUnavailable)) throw error;
    // A whole batch can fail again after cooldown. Put unchecked machines ahead of those retries.
    const time = now();
    const recorded = await db
      .prepare(`UPDATE allocations SET reap_after=?,
        inspect_after=? + max(?, CASE inspect_failures WHEN 0 THEN 600 WHEN 1 THEN 1800 ELSE 7200 END),
        inspect_failures=min(inspect_failures+1,3)
        WHERE environment=? AND name=? AND generation=? AND state=?
          AND EXISTS (SELECT 1 FROM gate WHERE owner=? AND deadline>?)`)
      .bind(
        time,
        time,
        error.retry,
        row.environment,
        row.name,
        row.generation,
        row.state,
        owner,
        time,
      )
      .run()
      .catch(() => null);
    // Preserve Retry-After through the account gate when this tunnel's cooldown was not saved.
    if (!recorded?.meta.changes) throw new AccountUnavailable(error.retry || 5);
    return;
  }
  const seen = observation(row, tunnel);
  const time = now();
  const observed = seen?.online ? time : seen?.estimated ? 0 : Math.ceil(seen?.since ?? 0);
  const lastAlive = await db
    .prepare(`UPDATE allocations SET observed_alive=max(observed_alive,?),reap_after=?,
      inspect_after=0,inspect_failures=0
    WHERE environment=? AND name=? AND generation=? AND state=?
      AND EXISTS (SELECT 1 FROM gate WHERE owner=? AND deadline>?)
    RETURNING last_alive`)
    .bind(
      observed,
      seen ? 0 : time,
      row.environment,
      row.name,
      row.generation,
      row.state,
      owner,
      time,
    )
    .first<number>("last_alive");
  if (lastAlive === null || seen?.since === undefined || lastAlive > time - offlineSeconds) return;
  return { row, tunnel, since: seen.since, lastAlive };
}

async function reclaimOne(db: D1Database, api: Provider, owner: string) {
  const { results } = await db
    .prepare(`SELECT * FROM allocations
    WHERE state IN ('ready','pending') AND access_until>unixepoch() AND last_alive<=? AND inspect_after<=?
    ORDER BY reap_after,last_alive,environment LIMIT ?`)
    .bind(now() - offlineSeconds, now(), candidateLimit)
    .all<Allocation>();
  const candidates = [];
  for (const row of results) {
    const candidate = await inspect(db, api, owner, row);
    if (candidate) candidates.push(candidate);
  }
  candidates.sort(
    (a, b) =>
      // A zero timestamp carries no confirmed activity to compare with dated candidates.
      Number(!a.lastAlive) - Number(!b.lastAlive) ||
      a.lastAlive - b.lastAlive ||
      a.row.environment.localeCompare(b.row.environment),
  );
  for (const { row, tunnel, since } of candidates) {
    let closing;
    try {
      // The version and idle checks are atomic with the transition: renewals bypass the gate.
      closing = await update(
        db,
        row,
        owner,
        {
          state: "releasing",
          tunnel: tunnel?.id ?? null,
          step: row.state === "ready" ? reclaimReady : reclaimPending,
        },
        "reclaim",
      );
    } catch (error) {
      if (error instanceof Failure && error.message === "stale-generation") continue;
      throw error;
    }
    if (await finishReclaim(db, api, owner, closing, since)) return true;
  }
  return false;
}

async function finishReclaim(
  db: D1Database,
  api: Provider,
  owner: string,
  row: Allocation,
  expectedSince?: number,
) {
  const previous: Allocation = {
    ...row,
    state: row.step === reclaimReady ? "ready" : "pending",
    step: 0,
  };
  const check = await inspect(db, api, owner, row);
  if (
    !check ||
    (expectedSince !== undefined && check.since !== expectedSince) ||
    (check.tunnel?.id ?? null) !== row.tunnel
  ) {
    await update(db, row, owner, previous);
    return false;
  }
  await finishRelease(db, api, owner, row, check.tunnel ?? null);
  return true;
}

async function claim(
  env: Settings,
  api: Provider,
  owner: string,
  access: TunnelEntitlement,
  generation: number,
  port: number,
): Promise<TunnelReply> {
  const environment = access.environmentId;
  const db = env.DB;
  let row = await read(db, environment);
  if ((row?.generation ?? 0) !== generation) throw conflict();
  if (row?.state === "releasing") throw new Failure(503, "busy", 10);
  const previousState = row?.state;
  if (!row || row.state === "released") {
    if (row && (await api.findRecords(row.hostname)).length) throw new Failure(409, "dns-conflict");
    await admit(db, api, owner, { slot: true, dns: true, tunnel: true });
    const host = row?.hostname ?? (await reserveHost(env));
    const inserted = await db
      .prepare(`INSERT INTO allocations(environment,generation,state,hostname,name,port,renewed,account_id,binding_version,access_until)
    SELECT ?,?,'pending',?,?,?,unixepoch(),?,?,? WHERE EXISTS(SELECT 1 FROM gate WHERE owner=? AND deadline>unixepoch()) AND ${authorized}
    ON CONFLICT(environment) DO UPDATE SET state='pending',name=excluded.name,
    port=excluded.port,renewed=excluded.renewed,tunnel=NULL,dns=NULL,step=0,pending_from=NULL,reap_after=0,observed_alive=0,
    inspect_after=0,inspect_failures=0,account_id=excluded.account_id,binding_version=excluded.binding_version,
    access_until=excluded.access_until,close_reason=NULL
    WHERE allocations.state='released' AND allocations.generation=excluded.generation RETURNING *`)
      .bind(
        environment,
        generation,
        host,
        "vb-" + random(),
        port,
        access.sub,
        access.bindingVersion,
        access.exp,
        owner,
        ...parameters(access),
      )
      .first<Allocation>();
    if (!inserted) {
      await assertBinding(db, access);
      throw conflict();
    }
    row = inserted;
  } else if (row.state === "ready" || row.port !== port) {
    row = await update(
      db,
      row,
      owner,
      {
        state: "pending",
        generation: row.generation + (port === row.port ? 0 : 1),
        pending_from: port === row.port ? null : row.generation,
        port,
        renewed: now(),
      },
      access,
    );
  } else {
    row = await update(db, row, owner, { renewed: now() }, access);
  }
  const found = row.tunnel ? await api.getTunnel(row.tunnel) : await api.findTunnel(row.name);
  if (
    (row.tunnel && found?.id !== row.tunnel) ||
    (found && (found.deleted_at || found.name !== row.name))
  )
    throw new Failure(409, "ownership-mismatch");
  const records = await api.findRecords(row.hostname);
  const existing = records[0];
  let dns = existing?.id;
  if (existing && (!found || records.length !== 1 || !owns(existing, { ...row, tunnel: found.id })))
    throw new Failure(409, "dns-conflict");
  if (previousState === "pending" || (previousState === "ready" && !dns))
    await admit(db, api, owner, { slot: false, dns: !dns, tunnel: !found });
  const tunnel = found ?? (await api.create(row.name));
  if (tunnel.deleted_at) throw new Failure(409, "ownership-mismatch");
  if (!row.tunnel) row = await update(db, row, owner, { tunnel: tunnel.id });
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
  row = await update(
    db,
    row,
    owner,
    { state: "ready", pending_from: null, renewed: now() },
    access,
  );
  return { status: "ready", generation: row.generation, hostname: row.hostname, connectorToken };
}
async function release(
  env: Settings,
  api: Provider,
  owner: string,
  environment: string,
  generation: number,
): Promise<TunnelReply> {
  const db = env.DB;
  let row = await read(db, environment);
  // Even a wait with no resources may have a signed claim or close still in flight.
  if (!row) {
    if (generation !== 0) throw conflict();
    const host = await reserveHost(env);
    const result = await db
      .prepare(`INSERT INTO allocations(environment,generation,state,hostname,name,port,renewed,step)
      SELECT ?,1,'released',?,?,0,?,4 WHERE EXISTS(SELECT 1 FROM gate WHERE owner=? AND deadline>?)`)
      .bind(environment, host, "vb-" + random(), now(), owner, now())
      .run();
    if (!result.meta.changes) throw conflict();
    return { status: "released", generation: 1 };
  }
  if (row.state === "released") {
    if (generation > row.generation) throw conflict();
    if (generation === row.generation)
      row = await update(db, row, owner, { generation: generation + 1 });
    return { status: "released", generation: row.generation };
  }
  // A failed change has no ready response. Only that in-flight change still accepts its prior version.
  const closingPending =
    (row.state === "pending" || row.state === "releasing") && row.pending_from === generation;
  if (row.generation !== generation && !closingPending) throw conflict();
  if (row.state !== "releasing" || row.step < 0)
    row = await update(db, row, owner, { state: "releasing", step: 0, close_reason: "user" });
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
      checked !== undefined
        ? checked
        : row.tunnel
          ? await api.getTunnel(row.tunnel)
          : await api.findTunnel(row.name);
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

async function due(db: D1Database, limit: number) {
  const rows = await db
    .prepare(`SELECT * FROM allocations
    WHERE state IN ('pending','ready') AND (access_until IS NULL OR access_until<=unixepoch())
    ORDER BY access_until,environment LIMIT ?`)
    .bind(limit)
    .all<Allocation>();
  return rows.results;
}

async function expire(db: D1Database, api: Provider, owner: string, row: Allocation) {
  const closing = await db
    .prepare(`UPDATE allocations SET state='releasing',step=0,
    close_reason='expired',reap_after=0
    WHERE environment=? AND generation=? AND state=? AND binding_version IS ? AND account_id IS ?
      AND access_until IS ? AND (access_until IS NULL OR access_until<=unixepoch())
      AND EXISTS (SELECT 1 FROM gate WHERE owner=? AND deadline>unixepoch())
    RETURNING *`)
    .bind(
      row.environment,
      row.generation,
      row.state,
      row.binding_version,
      row.account_id,
      row.access_until,
      owner,
    )
    .first<Allocation>();
  if (!closing) return false;
  await finishRelease(db, api, owner, closing);
  return true;
}

async function prepareLine(
  db: D1Database,
  api: Provider,
  owner: string,
  access: TunnelEntitlement,
) {
  await bindAccount(db, owner, access);
  const old = await db
    .prepare(`SELECT * FROM allocations WHERE account_id=? AND binding_version<?
    AND state!='released'`)
    .bind(access.sub, access.bindingVersion)
    .all<Allocation>();
  for (const row of old.results) {
    if (row.state !== "releasing" || row.reap_after > now())
      throw new Failure(503, "busy", Math.max(2, row.reap_after - now()));
    await finishRelease(db, api, owner, row);
  }
  const current = await read(db, access.environmentId);
  if (current && current.state !== "released") {
    if (current.state === "releasing") throw new Failure(503, "busy", 10);
    if (!current.access_until || current.access_until <= now()) {
      await expire(db, api, owner, current);
    } else if (
      current.account_id !== access.sub ||
      current.binding_version !== access.bindingVersion
    ) {
      throw new Failure(403, "device-mismatch");
    }
  }
  await assertBinding(db, access);
}

async function registered(db: D1Database, environment: string): Promise<TunnelReply> {
  const row = await read(db, environment);
  return {
    status: "registered",
    generation: row?.generation ?? 0,
    ...(row && row.state !== "released" ? { leaseId: row.name } : {}),
  };
}

async function handle(req: Request, env: Settings): Promise<TunnelReply> {
  const url = new URL(req.url);
  if (
    req.method !== "POST" ||
    url.search ||
    !Object.values<string>(tunnelPaths).includes(url.pathname)
  )
    throw new Failure(404, "not-found");
  const { environment, input, access } = await authenticate(req, env);
  const db = env.DB;
  if (input.action === "release")
    return exclusive(env, (api, owner) => release(env, api, owner, environment, input.generation));
  if (input.action === "register" && input.purpose === "release")
    return registered(db, environment);
  if (!access) throw new Failure(401, "invalid-entitlement");
  if (input.action === "renew") {
    await renew(db, access, input.generation);
    return { status: "renewed", generation: input.generation };
  }
  return exclusive(env, async (api, owner) => {
    await prepareLine(db, api, owner, access);
    if (input.action === "claim")
      return claim(env, api, owner, access, input.generation, input.port);
    return registered(db, environment);
  });
}

async function clean(env: Settings, row: Allocation) {
  const db = env.DB;
  try {
    await exclusive(env, async (api, owner) => {
      if (row.state !== "releasing") {
        await expire(db, api, owner, row);
        return;
      }
      const current = await read(db, row.environment);
      if (
        current?.state !== "releasing" ||
        current.generation !== row.generation ||
        current.reap_after > now()
      )
        return;
      if (current.step >= 0) await finishRelease(db, api, owner, current);
      else if (!current.access_until || current.access_until <= now())
        await expire(db, api, owner, current);
      else await finishReclaim(db, api, owner, current);
    });
  } catch (error) {
    if (error instanceof Failure && error.message === "busy") return false;
    const retry = error instanceof Failure ? error.retry : 0;
    await db
      .prepare(
        `UPDATE allocations SET reap_after=? WHERE environment=? AND generation=? AND state='releasing'`,
      )
      .bind(now() + Math.max(600, retry), row.environment, row.generation)
      .run();
    if (error instanceof AccountUnavailable) return false;
  }
  return true;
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
      .prepare(`SELECT * FROM allocations WHERE reap_after<=unixepoch() AND state='releasing'
      ORDER BY reap_after,renewed LIMIT 2`)
      .all<Allocation>();
    // Each complete close uses up to six provider calls. Reserve capacity for interrupted releases.
    let budget = 6;
    for (const row of results) {
      if (!(await clean(env, row))) return;
      budget--;
    }
    while (budget > 0) {
      const batch = await due(db, Math.min(budget, 3));
      if (!batch.length) return;
      for (const row of batch) {
        if (!(await clean(env, row))) return;
        budget--;
      }
    }
  },
};
