-- Migration: 0543_write_receipts_operations.sql
--
-- A write that timed out answers `pending` with an operation id, and its retry
-- returns the first answer instead of writing again (reports 8bbb8f15,
-- 4b96ded2, a6bce662; plan "Writes that answer a timeout after they
-- committed", decisions A1 35237861, A2 893fe259).
--
-- `write_receipts` (0531) already holds a guarded write's claim and its first
-- answer. Two columns make it the record of a write whose answer was not
-- delivered:
--   operation_id   the id a `pending` answer names; `GET /operations/:id` and
--                  `synap_get_operation` read the write by it. NULL on a row
--                  that never answered `pending`.
--   delivered_at   when a content-keyed write's stored answer reached its
--                  caller (a retry replayed it, or the operation was read).
--                  After that an identical call is a new write: "no answer
--                  delivered means not done yet". NULL until then; an
--                  explicit key's row replays for its 24 hours regardless.
-- `status` gains the word 'failed' (the write ended in an error after its
-- caller was answered `pending`): no DDL, the column is free text.
--
-- Additive, idempotent. Also in 0000_baseline_schema.sql and schema-coherence.ts.

ALTER TABLE "write_receipts" ADD COLUMN IF NOT EXISTS "operation_id" uuid;
ALTER TABLE "write_receipts" ADD COLUMN IF NOT EXISTS "delivered_at" timestamptz;

-- The operation read: one row per operation id.
CREATE UNIQUE INDEX IF NOT EXISTS "write_receipts_operation_uq"
  ON "write_receipts" ("operation_id")
  WHERE "operation_id" IS NOT NULL;
