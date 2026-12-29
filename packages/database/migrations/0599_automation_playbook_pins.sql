-- 0599 — pin the playbooks every automation starts, as they are at deploy.
--
-- A playbook an automation starts runs as the automation's OWNER, and any
-- member of its space may edit it. Since this release an automation keeps,
-- per playbook it starts, the version and space its owner stood behind
-- (`automations.metadata.playbookPins`, server-owned;
-- packages/database/src/utils/automation-playbook-pin.ts), and a run starts
-- the playbook on its own only while that still holds: another member's edit
-- or move turns the step into a card for the owner.
--
-- Automations saved before this release carry no pin. An automation with no
-- pin runs a playbook on its own only when the playbook's latest version is
-- its owner's own, so without this backfill most would ask their owner once at
-- their first run. This pins every automation that is not archived, for each
-- playbook its flow names by id (a `playbook_run` node with a `playbookId`,
-- loop bodies included), at the playbook's version and space now; an edit
-- made after the deploy then lapses it. A node naming its playbook only by
-- name is left to that first-run rule (the name is read at run time, in the
-- automation's space).
--
-- Data only, schema untouched. Idempotent: a playbook an automation already
-- pins is left as it is.

WITH started AS (
  SELECT DISTINCT
    a."id" AS automation_id,
    p."id"::text AS playbook_id,
    p."version" AS version,
    p."workspace_id" AS workspace_id
  FROM "automations" a
  CROSS JOIN LATERAL jsonb_path_query(
    a."flow_definition",
    'lax $.**?(@.type == "playbook_run").data.playbookId'
  ) AS ref(pid)
  JOIN "playbooks" p ON p."id"::text = (ref.pid #>> '{}')
  WHERE a."status" <> 'archived'
    AND jsonb_typeof(ref.pid) = 'string'
    AND NOT (COALESCE(a."metadata" -> 'playbookPins', '{}'::jsonb) ? (ref.pid #>> '{}'))
),
pins AS (
  SELECT
    automation_id,
    jsonb_object_agg(
      playbook_id,
      jsonb_build_object('version', version, 'workspaceId', workspace_id)
    ) AS pins
  FROM started
  GROUP BY automation_id
)
UPDATE "automations" a
SET "metadata" = COALESCE(a."metadata", '{}'::jsonb)
  || jsonb_build_object(
    'playbookPins',
    COALESCE(a."metadata" -> 'playbookPins', '{}'::jsonb) || pins.pins
  )
FROM pins
WHERE a."id" = pins.automation_id;
