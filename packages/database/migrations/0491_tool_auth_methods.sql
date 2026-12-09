-- 0491 — several ways to connect one capability tool (design 26e884d9,
-- founder-approved 8 Dec 2026, slice M1).
--
-- A capability tool may declare `methods[]` (Synap's App through the broker,
-- your own App key, a personal token). Install writes ONE anchor row (the
-- tool's name, governance, grants and verb catalog; the proposal target; no
-- credential) and ONE row per method carrying that method's credential:
--
--   tools.method_of   — the anchor's id on a method row; NULL on an anchor and
--                       on a plain tool (its own one implicit method). Deleting
--                       the anchor deletes its method rows.
--   tools.auth_method — the method key on a method row (one per anchor).
--   secrets.auth_method — the method key a credential row serves; NULL = not
--                       tied to one method.
--
-- (0488, 0489 and 0490 are claimed by open PRs.)

ALTER TABLE "tools" ADD COLUMN IF NOT EXISTS "method_of" uuid REFERENCES "tools"("id") ON DELETE CASCADE;
ALTER TABLE "tools" ADD COLUMN IF NOT EXISTS "auth_method" text;
CREATE UNIQUE INDEX IF NOT EXISTS "idx_tools_method_of_auth_method" ON "tools" ("method_of", "auth_method")
  WHERE method_of IS NOT NULL;

ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "auth_method" text;
