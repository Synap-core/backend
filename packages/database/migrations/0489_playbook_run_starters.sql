-- 0489_playbook_run_starters
--
-- An automation whose own flow starts a playbook (a `playbook_run` node with
-- `data.playbookId`) gets its `playbook_automations` row, role `starter`.
-- Until now nothing wrote one, so the Process read (which reads only the join
-- table, 0425) listed such an automation "outside any process" while the space
-- map, which reads the flow, drew it starting the playbook. From this release
-- the automation write door keeps these rows in step with the flow
-- (`syncPlaybookRunStarters`, services/playbooks/playbook-automation-links.ts:
-- create, update, delete); this copies the ones that exist.
--
-- Only data: the role column is free text, no schema change.
--   - a node naming its playbook only by name is skipped (the write door stamps
--     the id at save; resolving a name here would be a guess);
--   - an id that names no playbook is skipped (no dangling soft link);
--   - archived automations are skipped (a backfill does not dress up history;
--     an archived automation saved again gets its row from the door);
--   - a pair already in the table keeps its row and role (an activator's
--     automation stays `activator`).
--
-- Re-runnable: ON CONFLICT DO NOTHING, so a second run changes nothing.

INSERT INTO "playbook_automations" ("playbook_id", "automation_id", "role")
SELECT DISTINCT p."id", a."id", 'starter'
  FROM "automations" a
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(a."flow_definition" -> 'nodes') = 'array'
         THEN a."flow_definition" -> 'nodes'
         ELSE '[]'::jsonb END
  ) n
  -- The value is cast, never the key (the PK index stays usable); the CASE
  -- keeps a malformed id from ever reaching the cast.
  JOIN "playbooks" p
    ON p."id" = CASE
         WHEN btrim(n -> 'data' ->> 'playbookId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         THEN btrim(n -> 'data' ->> 'playbookId')::uuid
       END
 WHERE a."status" <> 'archived'
   AND n ->> 'type' = 'playbook_run'
ON CONFLICT ("playbook_id", "automation_id") DO NOTHING;
