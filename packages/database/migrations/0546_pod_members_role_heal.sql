-- 0546: the pod role lives on `pod_members` too (R3 W1, founder 17 Dec 2026:
-- "the role record is pod_members").
--
-- Today the pod's owner and admins are the `owner` / `admin` members of the
-- `pod-admin` system space. `pod_members.pod_role` was backfilled once (0205,
-- the space's `owner_id` only) and then written by the ownership hand-over
-- alone: `seedAdminUser` and `create-admin-user` never wrote it, so on a pod
-- born after 0205 the owner holds no `pod_members` row. This heals the record
-- from the space; from this release every writer of the space writes both
-- (`mirrorPodRoleFromSpace`, @synap/database utils/pod-role.ts). The space
-- stays the answer until the cut-over (W3); the reader compares the two and
-- logs `pod_role_drift` (W2).
--
-- Derived from the LIVE space (not archived: the rule `getPodAdminRole`
-- reads), owner first:
--   1. a space `owner` is a live `owner` row;
--   2. a space `admin` is a live `admin` row, except over a `pod_members`
--      owner, which is reported and never overwritten (a person decides);
--   3. a `pod_members` admin the space does not list becomes `member`, and
--      is reported (the space is the answer until W3).
-- A `pod_members` owner the space does not confirm is reported (NOTICE), not
-- changed. A pod with no live pod-admin space (a fresh pod) changes nothing.
--
-- Idempotent: a second run finds every row already derived.
-- Rollback: nothing to undo; the space is still the answer, and the next
-- release's mirror keeps the two equal.

ALTER TABLE "pod_members" ADD COLUMN IF NOT EXISTS "removed_at" timestamp with time zone;

DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT pm.user_id, pm.pod_role,
           (SELECT string_agg(DISTINCT wm.role, ',')
              FROM workspace_members wm
              JOIN workspaces w ON w.id = wm.workspace_id
             WHERE w.system_slug = 'pod-admin' AND w.archived_at IS NULL
               AND wm.user_id = pm.user_id) AS space_role
      FROM pod_members pm
     WHERE pm.pod_role = 'owner'
       AND NOT EXISTS (
         SELECT 1 FROM workspace_members wm
           JOIN workspaces w ON w.id = wm.workspace_id
          WHERE w.system_slug = 'pod-admin' AND w.archived_at IS NULL
            AND wm.user_id = pm.user_id AND wm.role = 'owner')
  LOOP
    RAISE NOTICE 'pod_role_drift: pod_members says owner for %, the pod-admin space says % (left as is)',
      r.user_id, coalesce(r.space_role, 'nothing');
  END LOOP;
END $$;

-- 1. Space owners.
INSERT INTO "pod_members" ("user_id", "pod_role")
SELECT DISTINCT wm.user_id, 'owner'
  FROM workspace_members wm
  JOIN workspaces w ON w.id = wm.workspace_id
 WHERE w.system_slug = 'pod-admin' AND w.archived_at IS NULL
   AND wm.role = 'owner'
ON CONFLICT ("user_id") DO UPDATE
   SET "pod_role" = 'owner', "removed_at" = NULL
 WHERE pod_members.pod_role IS DISTINCT FROM 'owner'
    OR pod_members.removed_at IS NOT NULL;

-- 2. Space admins (not also a space owner), never over a pod_members owner.
INSERT INTO "pod_members" ("user_id", "pod_role")
SELECT DISTINCT wm.user_id, 'admin'
  FROM workspace_members wm
  JOIN workspaces w ON w.id = wm.workspace_id
 WHERE w.system_slug = 'pod-admin' AND w.archived_at IS NULL
   AND wm.role = 'admin'
   AND NOT EXISTS (
     SELECT 1 FROM workspace_members o
      WHERE o.workspace_id = wm.workspace_id
        AND o.user_id = wm.user_id AND o.role = 'owner')
ON CONFLICT ("user_id") DO UPDATE
   SET "pod_role" = 'admin', "removed_at" = NULL
 WHERE pod_members.pod_role <> 'owner'
   AND (pod_members.pod_role <> 'admin' OR pod_members.removed_at IS NOT NULL);

-- 3. A pod_members admin the live space does not list: member.
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    UPDATE pod_members pm SET pod_role = 'member'
     WHERE pm.pod_role = 'admin'
       AND NOT EXISTS (
         SELECT 1 FROM workspace_members wm
           JOIN workspaces w ON w.id = wm.workspace_id
          WHERE w.system_slug = 'pod-admin' AND w.archived_at IS NULL
            AND wm.user_id = pm.user_id AND wm.role IN ('owner', 'admin'))
     RETURNING pm.user_id
  LOOP
    RAISE NOTICE 'pod_role_drift: % was admin on pod_members only; now member (the pod-admin space is the answer)',
      r.user_id;
  END LOOP;
END $$;
