-- 0484 — a refusal knows the session it happened in (tickets 21c5b6, 2d35c3).
--
-- A scheduled run whose key, or its agent's limit, refused what its playbook
-- needed ended its turn `completed` and its session `closed`, 0 outcomes met,
-- nothing waiting. The turn's end now ends such a run `failed` with what was
-- refused (`run-access-refusals.ts`), and it must read only ITS refusals: one
-- agent (Synap AI) works every session of its person at once, so a refusal
-- matched by agent and time would fail one run for another's.
--
--   last_session_id — the session the latest refusal of this key and
--     permission set was made in (the caller's named session, MCP `sessionId`
--     or Hub `X-Session-Id`); NULL outside a session. Overwritten by the next
--     refusal of the same set: a run then reads nothing (never another's).
--
-- No owner or space column: refusals are read through their key.

ALTER TABLE "access_refusals" ADD COLUMN IF NOT EXISTS "last_session_id" uuid;
CREATE INDEX IF NOT EXISTS "access_refusals_session_idx"
  ON "access_refusals" ("last_session_id") WHERE "last_session_id" IS NOT NULL;
