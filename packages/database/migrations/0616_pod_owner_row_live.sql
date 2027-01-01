-- 0616: the pod's owner is a live member of it, seated or only named.
--
-- The Pod Admin space names the pod's owner, who owns it with no seat of their
-- own while no person holds an owner's seat there (`isNamedOwner`,
-- @synap/database utils/space-owner.ts). Their `pod_members` row is live. 0357
-- stamped every row whose person held no seat, theirs with the others; this
-- clears that stamp, for them alone.
--
-- Only when ALL of it holds:
--   - the live Pod Admin space names them, a person, and the name counts;
--   - they hold no seat in any space;
--   - no removal from the pod is logged for them (one that left them a place
--     is none, as in `removedFromPodSince`, services/pod-user-access.ts).
-- Nobody else's row, and no role, is touched.
--
-- Idempotent: a second run finds the row live, and a removal made since is
-- logged. Rollback: nothing to undo; the row reads as it did when they joined.

SET LOCAL lock_timeout = '5s';

UPDATE "pod_members" AS pm
   SET "removed_at" = NULL
  FROM "workspaces" w, "users" u
 WHERE w."system_slug" = 'pod-admin'
   AND w."archived_at" IS NULL
   AND w."owner_id" = pm."user_id"
   AND u."id" = pm."user_id"
   AND u."user_type" <> 'agent'
   AND pm."removed_at" IS NOT NULL
   AND NOT EXISTS (
     SELECT 1 FROM "workspace_members" os
       JOIN "users" ou ON ou."id" = os."user_id"
      WHERE os."workspace_id" = w."id"
        AND os."role" = 'owner' AND ou."user_type" <> 'agent')
   AND NOT EXISTS (
     SELECT 1 FROM "workspace_members" wm WHERE wm."user_id" = pm."user_id")
   AND NOT EXISTS (
     SELECT 1 FROM "events" e
      WHERE e."type" = 'workspaceMember.removeFromPod.completed'
        AND e."timestamp" >= '2026-05-01'
        AND e."subject_type" = 'workspaceMember'
        AND e."subject_id" = pm."user_id"
        AND NOT coalesce(e."data" -> 'sessionsEnded' = 'null'::jsonb, false)
        AND NOT coalesce(e."data" ->> 'identity' = 'kept' AND e."data" -> 'identityKeptBy' = '[]'::jsonb, false)
        AND coalesce(e."data" -> 'errors', '[]'::jsonb) = '[]'::jsonb);
