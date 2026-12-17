-- Old rows and clients that write only renewed automatically use that timestamp.
ALTER TABLE allocations ADD COLUMN observed_alive INTEGER NOT NULL DEFAULT 0;
ALTER TABLE allocations ADD COLUMN last_alive INTEGER
  GENERATED ALWAYS AS (max(renewed, observed_alive)) VIRTUAL;
ALTER TABLE allocations ADD COLUMN inspect_after INTEGER NOT NULL DEFAULT 0;
ALTER TABLE allocations ADD COLUMN inspect_failures INTEGER NOT NULL DEFAULT 0;

-- Discard old batch cooldowns, keeping interrupted releases on their retry schedule.
UPDATE allocations SET reap_after=0 WHERE state IN ('ready','pending') AND reap_after<>0;
