CREATE TABLE machines (
  environment TEXT PRIMARY KEY NOT NULL,
  fingerprint TEXT NOT NULL UNIQUE
);
INSERT INTO machines(environment, fingerprint)
SELECT environment, fingerprint FROM invites
WHERE length(environment)>0 AND length(fingerprint)>0;

CREATE TABLE account_bindings (
  account_id TEXT PRIMARY KEY NOT NULL,
  binding_version INTEGER NOT NULL CHECK (binding_version>0),
  device_id TEXT NOT NULL,
  environment TEXT NOT NULL REFERENCES machines(environment),
  fingerprint TEXT NOT NULL
);

CREATE TABLE allocations_new (
  environment TEXT PRIMARY KEY NOT NULL REFERENCES machines(environment),
  generation INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending','ready','releasing','released')),
  hostname TEXT NOT NULL,
  name TEXT NOT NULL UNIQUE,
  tunnel TEXT,
  dns TEXT,
  port INTEGER NOT NULL,
  renewed INTEGER NOT NULL,
  step INTEGER NOT NULL DEFAULT 0,
  pending_from INTEGER,
  reap_after INTEGER NOT NULL DEFAULT 0,
  observed_alive INTEGER NOT NULL DEFAULT 0,
  last_alive INTEGER GENERATED ALWAYS AS (max(renewed, observed_alive)) VIRTUAL,
  inspect_after INTEGER NOT NULL DEFAULT 0,
  inspect_failures INTEGER NOT NULL DEFAULT 0,
  account_id TEXT,
  binding_version INTEGER,
  access_until INTEGER,
  close_reason TEXT
);
-- A missing deadline is immediately due. Never restore an unverified line after an idle recheck.
INSERT INTO allocations_new (
  environment, generation, state, hostname, name, tunnel, dns, port, renewed,
  step, pending_from, reap_after, observed_alive, inspect_after, inspect_failures, close_reason
)
SELECT environment, generation, state, hostname, name, tunnel, dns, port, renewed,
  max(step,0), pending_from, CASE WHEN step<0 THEN 0 ELSE reap_after END,
  observed_alive, inspect_after, inspect_failures,
  CASE WHEN state IN ('ready','pending') OR step<0 THEN 'expired' END
FROM allocations;

DROP TABLE allocations;
ALTER TABLE allocations_new RENAME TO allocations;
CREATE INDEX lease_expiry ON allocations(state,renewed);
CREATE INDEX access_expiry ON allocations(state,access_until,environment);
CREATE INDEX account_lines ON allocations(account_id,binding_version);
DROP TABLE invites;
