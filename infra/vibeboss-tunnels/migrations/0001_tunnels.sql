CREATE TABLE invites (
  digest TEXT PRIMARY KEY,
  environment TEXT UNIQUE,
  fingerprint TEXT UNIQUE,
  registration_bucket TEXT
);
CREATE TABLE proofs (
  fingerprint TEXT NOT NULL,
  jti TEXT NOT NULL,
  expires INTEGER NOT NULL,
  PRIMARY KEY (fingerprint, jti)
);
CREATE INDEX proof_expiry ON proofs(expires);
CREATE TABLE allocations (
  environment TEXT PRIMARY KEY REFERENCES invites(environment),
  generation INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending','ready','releasing','released')),
  hostname TEXT NOT NULL,
  name TEXT NOT NULL UNIQUE,
  tunnel TEXT,
  dns TEXT,
  port INTEGER NOT NULL,
  renewed INTEGER NOT NULL,
  step INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX lease_expiry ON allocations(state,renewed);
-- Names survive release, so an old browser origin never changes owners.
CREATE TABLE reserved_hosts (hostname TEXT PRIMARY KEY);
CREATE TABLE gate (id INTEGER PRIMARY KEY CHECK (id=1), owner TEXT, deadline INTEGER NOT NULL, resume INTEGER NOT NULL);
INSERT INTO gate VALUES(1,NULL,0,0);
