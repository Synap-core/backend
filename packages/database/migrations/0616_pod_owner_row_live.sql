-- 0616: the pod's owner keeps their membership row.
--
-- The live Pod Admin space names the pod's owner. While nobody else holds an
-- owner's seat there the name counts, and they need no seat of their own
-- (`isNamedOwner`, @synap/database utils/space-owner.ts). Their `pod_members`
-- row is live all the same: this clears its `removed_at`, for that ONE person.
--
-- Only when ALL of it holds:
--   - the live (not archived) Pod Admin space names them, and they are a person;
--   - they hold no seat there, and no other person is seated there as owner;
--   - no removal from the pod is logged about them.
-- No other person's row and no other column is touched: an ordinary pod changes
-- zero rows. The NOTICE says how many, and nobody's name.
--
-- Idempotent: a second run finds the row live, and a removal made since is
-- logged. Rollback: nothing to undo.

SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  changed integer;
BEGIN
  UPDATE "pod_members" AS pm
     SET "removed_at" = NULL
    FROM "workspaces" w, "users" u
   WHERE pm."removed_at" IS NOT NULL
     AND w."system_slug" = 'pod-admin'
     AND w."archived_at" IS NULL
     AND w."owner_id" = pm."user_id"
     AND u."id" = pm."user_id"
     AND u."user_type" <> 'agent'
     AND NOT EXISTS (
       SELECT 1 FROM "workspace_members" s
        WHERE s."workspace_id" = w."id" AND s."user_id" = pm."user_id")
     AND NOT EXISTS (
       SELECT 1 FROM "workspace_members" os
         JOIN "users" ou ON ou."id" = os."user_id"
        WHERE os."workspace_id" = w."id"
          AND os."role" = 'owner' AND ou."user_type" <> 'agent')
     -- The door that logs it exists since 5 May 2026.
     AND NOT EXISTS (
       SELECT 1 FROM "events" e
        WHERE e."type" = 'workspaceMember.removeFromPod.completed'
          AND e."timestamp" >= '2026-05-01'
          AND e."subject_id" = pm."user_id");
  GET DIAGNOSTICS changed = ROW_COUNT;
  RAISE NOTICE '0616: % membership rows of the pod owner are live again', changed;
END $$;
