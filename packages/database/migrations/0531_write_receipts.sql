-- Migration: 0531_write_receipts.sql
--
-- A retried write returns the first (findings 6e63ad4a, 71358e8e, 3cbfd0fa,
-- d2f8e2bf, 7c00a6d3, 26aa479c).
--
-- A write lands on the pod while the client sees a failure: the client's
-- timeout is 15-30 s shorter than a slow door, or the pod's request timeout
-- answers 503 AFTER the handler wrote. The client retries and the write runs a
-- second time. The Hub `Idempotency-Key` cache was in process memory (lost on
-- every restart) and stored an answer only once the first request had finished,
-- so a retry sent while the first still ran executed twice; MCP tools with no
-- per-door store had no receipt at all.
--
-- One row per guarded write, CLAIMED before the write runs
-- (`INSERT … ON CONFLICT DO NOTHING`, the `capability_run_receipts` pattern):
--   principal      the person, `#device:<id>` (Hub, a device token) or
--                  `#agent:<id>` (MCP, an agent acting) appended
--   door           `hub:<METHOD> <path>` or `mcp:<tool name>`
--   key            the caller's idempotency key, or the derived content hash
--   request_hash   sha256 of the canonical request body / tool arguments
--   status         'writing' (claimed, the write is executing) | 'written'
--   response_*     the first answer, replayed to a retry (body capped at
--                  256 KB in the door; a larger one is kept as done without a
--                  body, so a retry is told "already done" and never re-runs)
--   created_at     the claim time: the window and the purge read it
--   completed_at   when the first answer was stored
--
-- A failed write (non-2xx, an error reply, a throw) DELETES its claim so the
-- client can retry. Rows older than 24 hours are purged in batches by the
-- `write-receipts-retention` job through `write_receipts_created_at_idx`.
--
-- Additive, idempotent. Also in 0000_baseline_schema.sql and schema-coherence.ts.

CREATE TABLE IF NOT EXISTS "write_receipts" (
  "id"              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "principal"       text NOT NULL,
  "door"            text NOT NULL,
  "key"             text NOT NULL,
  "request_hash"    text NOT NULL,
  "status"          text NOT NULL DEFAULT 'writing',
  "response_status" integer,
  "response_body"   text,
  "content_type"    text,
  "created_at"      timestamptz NOT NULL DEFAULT now(),
  "completed_at"    timestamptz
);

-- The claim: one receipt per principal, door, key and request.
CREATE UNIQUE INDEX IF NOT EXISTS "write_receipts_claim_uq"
  ON "write_receipts" ("principal", "door", "key", "request_hash");

-- The purge reads the oldest rows first, a batch at a time.
CREATE INDEX IF NOT EXISTS "write_receipts_created_at_idx"
  ON "write_receipts" ("created_at");
