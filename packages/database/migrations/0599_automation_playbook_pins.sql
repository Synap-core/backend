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
-- Automations saved before this release carry no pin. This pins every
-- automation that is not archived, for each playbook its flow starts (a
-- `playbook_run` node, loop bodies included), at the playbook's version and
-- space now; an edit made after the deploy then lapses it. The playbook is
-- read as the run door reads it (`findStartedPlaybook`): by `playbookId` when
-- that playbook exists, else by `playbookName` among the playbooks usable in
-- the automation's space, its own first, then one shared with it, then a
-- pod-wide one. A name two playbooks answer to at the same rank, or that
-- answers to none, is not pinned: its run asks the owner.
--
-- Data only, schema untouched. Idempotent: a playbook an automation already
-- pins is left as it is.

WITH refs AS (
  SELECT DISTINCT
    a."id" AS automation_id,
    a."workspace_id" AS ws,
    NULLIF(node.n -> 'data' ->> 'playbookId', '') AS pid,
    NULLIF(node.n -> 'data' ->> 'playbookName', '') AS pname
  FROM "automations" a
  CROSS JOIN LATERAL jsonb_path_query(
    a."flow_definition",
    'lax $.**?(@.type == "playbook_run")'
  ) AS node(n)
  WHERE a."status" <> 'archived'
),
by_id AS (
  SELECT r.automation_id, p."id", p."version", p."workspace_id"
  FROM refs r
  JOIN "playbooks" p ON p."id"::text = r.pid
),
named AS (
  SELECT
    r.automation_id,
    r.pid,
    r.pname,
    p."id",
    p."version",
    p."workspace_id",
    rank() OVER (
      PARTITION BY r.automation_id, r.pid, r.pname
      ORDER BY CASE
        WHEN p."workspace_id" = r.ws THEN 0
        WHEN p."workspace_id" IS NULL THEN 2
        ELSE 1
      END
    ) AS pos
  FROM refs r
  JOIN "playbooks" p ON p."name" = r.pname
  WHERE r.pname IS NOT NULL
    -- The id wins when it names a playbook that exists.
    AND NOT EXISTS (SELECT 1 FROM "playbooks" x WHERE x."id"::text = r.pid)
    -- Usable in the automation's space: pod-wide, its own, or shared with it.
    AND (
      p."workspace_id" IS NULL
      OR (
        r.ws IS NOT NULL
        AND (
          p."workspace_id" = r.ws
          OR EXISTS (
            SELECT 1 FROM "space_access" sa
            WHERE sa."object_type" = 'playbook'
              AND sa."object_id" = p."id"
              AND sa."workspace_id" = r.ws
          )
        )
      )
    )
),
by_name AS (
  SELECT t.automation_id, t."id", t."version", t."workspace_id"
  FROM named t
  WHERE t.pos = 1
    AND (
      SELECT count(*) FROM named u
      WHERE u.automation_id = t.automation_id
        AND u.pid IS NOT DISTINCT FROM t.pid
        AND u.pname = t.pname
        AND u.pos = 1
    ) = 1
),
started AS (
  SELECT DISTINCT s.automation_id, s."id"::text AS playbook_id, s."version", s."workspace_id"
  FROM (SELECT * FROM by_id UNION ALL SELECT * FROM by_name) s
  JOIN "automations" a ON a."id" = s.automation_id
  WHERE NOT (COALESCE(a."metadata" -> 'playbookPins', '{}'::jsonb) ? s."id"::text)
),
pins AS (
  SELECT
    automation_id,
    jsonb_object_agg(
      playbook_id,
      jsonb_build_object('version', "version", 'workspaceId', "workspace_id")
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
