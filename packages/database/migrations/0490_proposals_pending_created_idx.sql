-- 0490 — the pending requests by filing time, for the expiry sweep.
--
-- The 6-hourly expiry pass (api `expire-lapsed-proposals.ts`) reads pending
-- requests filed before a bound: the class lapse (older than a day) and, since
-- plan W5 (7 Dec 2026), the requests nobody decided in 14 days
-- (`expireUnansweredRequests`). Without an index on the filing time those
-- reads walked every proposal ever filed. Partial: only pending rows, the few
-- the sweep can move.

CREATE INDEX IF NOT EXISTS "idx_proposals_pending_created_at"
  ON "proposals" ("created_at")
  WHERE "status" = 'pending';
