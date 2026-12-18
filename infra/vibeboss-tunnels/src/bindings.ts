import type { D1Database } from "@cloudflare/workers-types";
import type { TunnelEntitlement } from "../../../packages/contracts/src/vibebossTunnel.ts";
import { Failure, now } from "./auth.ts";

export const authorized = `unixepoch()<? AND EXISTS (
  SELECT 1 FROM account_bindings WHERE account_id=? AND binding_version=?
    AND device_id=? AND environment=? AND fingerprint=?)`;
export const parameters = (a: TunnelEntitlement) =>
  [a.exp, a.sub, a.bindingVersion, a.deviceId, a.environmentId, a.fingerprint] as const;

export async function assertBinding(db: D1Database, a: TunnelEntitlement) {
  const binding = await db
    .prepare("SELECT * FROM account_bindings WHERE account_id=?")
    .bind(a.sub)
    .first<{
      binding_version: number;
      device_id: string;
      environment: string;
      fingerprint: string;
    }>();
  if (a.exp <= now()) throw new Failure(401, "access-expired");
  if (binding && binding.binding_version > a.bindingVersion)
    throw new Failure(403, "binding-superseded");
  if (
    !binding ||
    binding.binding_version !== a.bindingVersion ||
    binding.device_id !== a.deviceId ||
    binding.environment !== a.environmentId ||
    binding.fingerprint !== a.fingerprint
  )
    throw new Failure(403, "device-mismatch");
}

// Renewals bypass the allocation gate. Publish the version and fence all old lines in one transaction.
export async function bindAccount(db: D1Database, owner: string, a: TunnelEntitlement) {
  const gate = "EXISTS (SELECT 1 FROM gate WHERE owner=? AND deadline>unixepoch())";
  await db.batch([
    db
      .prepare(`INSERT INTO account_bindings(account_id,binding_version,device_id,environment,fingerprint)
      SELECT ?,?,?,environment,fingerprint FROM machines
      WHERE environment=? AND fingerprint=? AND unixepoch()<? AND ${gate}
      ON CONFLICT(account_id) DO UPDATE SET binding_version=excluded.binding_version,
      device_id=excluded.device_id,environment=excluded.environment,fingerprint=excluded.fingerprint
      WHERE account_bindings.binding_version<excluded.binding_version`)
      .bind(a.sub, a.bindingVersion, a.deviceId, a.environmentId, a.fingerprint, a.exp, owner),
    db
      .prepare(`UPDATE allocations SET state='releasing',step=max(step,0),close_reason='superseded',reap_after=0
      WHERE account_id=? AND binding_version<? AND state!='released'
        AND (state!='releasing' OR step<0) AND ${gate} AND ${authorized}`)
      .bind(a.sub, a.bindingVersion, owner, ...parameters(a)),
  ]);
  await assertBinding(db, a);
}

export async function renew(db: D1Database, a: TunnelEntitlement, generation: number) {
  const result = await db
    .prepare(`UPDATE allocations SET renewed=max(renewed,unixepoch()),reap_after=0,
    access_until=max(access_until,?) WHERE environment=? AND state='ready' AND generation=?
    AND account_id=? AND binding_version=? AND access_until>unixepoch() AND ${authorized}`)
    .bind(a.exp, a.environmentId, generation, a.sub, a.bindingVersion, ...parameters(a))
    .run();
  if (!result.meta.changes) {
    await assertBinding(db, a);
    throw new Failure(409, "stale-generation");
  }
}
