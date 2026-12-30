-- A restored or cloud computer can start with a new environment and the same key. Each environment
-- still belongs to one key, but a key may enroll more than one environment.
-- D1 always enforces foreign keys. Reinsert every parent row before the transaction commits.
PRAGMA defer_foreign_keys=on;
CREATE TABLE machines_old AS SELECT environment, fingerprint FROM machines;
DROP TABLE machines;
CREATE TABLE machines (
  environment TEXT PRIMARY KEY NOT NULL,
  fingerprint TEXT NOT NULL
);
INSERT INTO machines(environment, fingerprint) SELECT environment, fingerprint FROM machines_old;
DROP TABLE machines_old;
