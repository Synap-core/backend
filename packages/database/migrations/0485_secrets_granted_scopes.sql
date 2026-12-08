-- 0485 — what a connected service may reach: the OAuth scopes its provider
-- granted, stored on the connection's registry row.
--
-- The scopes never reached the pod: Nango's auth webhook carries none, and
-- they sit on the broker's by-id connection read (`credentials.raw.scope`).
-- The pod now reads them when a connection is first mirrored and when the
-- control plane says it was (re)connected, and pod admin's Sources shows them.
--
--   granted_scopes — NULL = not read yet, or the provider reported none
--     (`scopes_read_at` tells the two apart). Never `[]`, and a failed read
--     keeps the previous value.
--   scopes_source  — `granted`: what the provider said it granted. The
--     requested scopes are never stored in its place.
--   scopes_read_at — when the broker last answered the scope read.
--
-- (0483 and 0484 are left to the two open PRs that both claim 0483.)

ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "granted_scopes" text[];
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "scopes_source" text;
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "scopes_read_at" timestamptz;
