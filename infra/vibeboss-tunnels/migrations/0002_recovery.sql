-- While reconfiguring an existing allocation, its owner still holds the previous generation.
ALTER TABLE allocations ADD COLUMN pending_from INTEGER;
ALTER TABLE allocations ADD COLUMN reap_after INTEGER NOT NULL DEFAULT 0;
