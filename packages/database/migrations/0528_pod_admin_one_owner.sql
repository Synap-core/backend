-- 0528: a pod has exactly one owner (founder, 15 Dec 2026, "Change the owner").
--
-- The pod's owner is the `owner` member of the `pod-admin` system space
-- (`getPodAdminRole`, `projectPodUserAccess`). Nothing refused a second one:
-- `addMember` takes role `owner`, and a hand-made row could add one. Ownership
-- now moves only through the transfer door (`transferPodOwnership`, accepted
-- by the invitee), which demotes the old owner BEFORE it seats the new one.
--
-- A trigger, not an index: a partial unique index cannot see
-- `workspaces.system_slug`, and ordinary spaces may have several owners. The
-- advisory lock serializes two transactions seating an owner at once, so the
-- second one's check sees the first one's committed row.
--
-- `to_jsonb(w) ->> 'system_slug'`, not `w.system_slug`: the baseline (0000)
-- creates this trigger before 0039 adds the column on a fresh pod, and a
-- plpgsql body naming a missing column fails at run time on every owner row.
--
-- Existing pods are not changed: a pod that already has two owners keeps
-- them (the trigger only refuses a NEW owner row while another exists). Audit
-- before deploying, and fix by hand (nothing here auto-fixes):
--   SELECT w.id, count(*) FROM workspace_members wm
--     JOIN workspaces w ON w.id = wm.workspace_id
--    WHERE w.system_slug = 'pod-admin' AND wm.role = 'owner'
--    GROUP BY w.id HAVING count(*) > 1;

CREATE OR REPLACE FUNCTION synap_guard_pod_admin_one_owner()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.role = 'owner' AND EXISTS (
    SELECT 1 FROM workspaces w
     WHERE w.id = NEW.workspace_id
       AND to_jsonb(w) ->> 'system_slug' = 'pod-admin'
  ) THEN
    PERFORM pg_advisory_xact_lock(hashtext('synap:pod-admin-one-owner'));
    IF EXISTS (
      SELECT 1 FROM workspace_members m
       WHERE m.workspace_id = NEW.workspace_id
         AND m.role = 'owner'
         AND m.id IS DISTINCT FROM NEW.id
    ) THEN
      RAISE EXCEPTION
        'pod-admin: a pod has exactly one owner; move ownership with the transfer, never a second owner row (workspace %)',
        NEW.workspace_id
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_pod_admin_one_owner ON workspace_members;
CREATE TRIGGER trg_pod_admin_one_owner
  BEFORE INSERT OR UPDATE OF role, workspace_id ON workspace_members
  FOR EACH ROW
  WHEN (NEW.role = 'owner')
  EXECUTE FUNCTION synap_guard_pod_admin_one_owner();
