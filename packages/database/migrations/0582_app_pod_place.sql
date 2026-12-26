-- 0582 — the POD PLACE an app's writes may reach (founder decision 097415a5,
-- 25 Dec 2026, plan 1f943464): rows in no space (`workspace_id IS NULL`),
-- one more place the person ticks on consent. A grant reaches it through a
-- scope whose `workspace_ids` is exactly the nil uuid (`NO_SPACE_ID`,
-- `@synap-core/types/grants`); no new grant column.
--
-- Additive + idempotent. Fresh installs also get the column from
-- 0000_baseline_schema.sql.
--
-- 1. oauth_clients.requested_pod_place — the writes the app's metadata
--    document declares at the pod place (`synap_requests[].podPlace: true`),
--    a subset of `requested_permissions`, each an `isPodPlaceWritePermission`.
--    '{}' for a DCR row and for a document cached before this ran: the next
--    refresh of the document (within 24 h) fills it, and until then the
--    consent offers those writes per space only, as before.
ALTER TABLE "oauth_clients" ADD COLUMN IF NOT EXISTS "requested_pod_place" text[] NOT NULL DEFAULT '{}';

-- 2. No space ever has the reserved id: a scope `[NO_SPACE_ID]` must never
--    name a real space. `gen_random_uuid()` never makes it; this keeps a hand
--    insert from making it either.
DO $$
BEGIN
  IF to_regclass('workspaces') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'workspaces_id_not_no_space_id'
  ) THEN
    ALTER TABLE "workspaces"
      ADD CONSTRAINT "workspaces_id_not_no_space_id"
      CHECK ("id" <> '00000000-0000-0000-0000-000000000000'::uuid);
  END IF;
END $$;
