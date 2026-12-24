-- 0494_playbook_run_starters_heal
--
-- A `starter` row (0489; `syncPlaybookRunStarters`) says "this automation's
-- own flow starts this playbook". Until this release two writes could leave
-- one whose flow no longer names the playbook: two concurrent saves of one
-- automation (the stale rows were worked out from the flow each save had
-- read), and the template reconcile overwriting a drifted flow without
-- touching the join rows. From this release every flow write heals the rows
-- by the table, in the same transaction as the flow; this removes the strays
-- already there.
--
-- Only `starter` rows are touched; a row of any other role is its writer's.
-- A starter row whose automation is gone goes too (there is no FK).
--
-- Data only. Re-runnable: a second run finds nothing to delete.

DELETE FROM "playbook_automations" pa
 WHERE pa."role" = 'starter'
   AND NOT EXISTS (
     SELECT 1
       FROM "automations" a
       CROSS JOIN LATERAL jsonb_array_elements(
         CASE WHEN jsonb_typeof(a."flow_definition" -> 'nodes') = 'array'
              THEN a."flow_definition" -> 'nodes'
              ELSE '[]'::jsonb END
       ) n
      WHERE a."id" = pa."automation_id"
        AND n ->> 'type' = 'playbook_run'
        -- The join row's id is compared as text (its value), never the
        -- automations key: the rows are already narrowed to one automation.
        AND lower(btrim(n -> 'data' ->> 'playbookId')) = pa."playbook_id"::text
   );
