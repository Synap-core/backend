-- Migration: 0547_connection_sync_state.sql
--
-- One person's sync state off the shared provider tool row (finding b2c546a4).
--
-- The run state of each connection (cursor, counts, errors, proposal id,
-- skipped-item samples) and the person's intake rules lived on the provider
-- TOOL row, at `tools.metadata.sync.kinds.<kind>.connections.<connectionId>`
-- and `...kinds.<kind>.intake.<connectionId>`. One workspace's tool row serves
-- every member's connection, and `tools.list` / `tools.get` return its metadata
-- whole: every member read every other member's sync details and rules.
--
-- They move to `connection_sync_state`, one row per tool x kind x connection,
-- read only by the sync runner and by doors that check the connection's owner.
-- The tool row keeps the kind's config (`enabled`, `windowDays`, `mapping`,
-- `suggestedRules`, ...).
--
-- Data: every existing state and rule set whose connection still has a
-- registry row (`secrets`) is copied, then both branches are removed from the
-- tool rows. A branch whose connection has no registry row is the leftover of
-- a gone connection (the runner never reads it) and is dropped with the strip.
-- Idempotent: a second run finds nothing left to move and copies nothing over
-- a row already there.
--
-- Also in 0000_baseline_schema.sql and schema-coherence.ts.

CREATE TABLE IF NOT EXISTS "connection_sync_state" (
  "tool_id"       uuid NOT NULL,
  "kind"          text NOT NULL,
  "connection_id" uuid NOT NULL REFERENCES "secrets"("id") ON DELETE CASCADE,
  "state"         jsonb,
  "intake"        jsonb,
  "updated_at"    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "connection_sync_state_pk" PRIMARY KEY ("tool_id", "kind", "connection_id")
);

CREATE INDEX IF NOT EXISTS "connection_sync_state_connection_idx"
  ON "connection_sync_state" ("connection_id");

-- Copy each connection's run state and intake rules off the tool rows. The
-- connection key is compared as a uuid only when it is one (a malformed key
-- has no registry row to belong to).
WITH branches AS (
  SELECT t.id AS tool_id, k.key AS kind, b.branch, c.key AS connection_key,
         c.value
  FROM "tools" t
  CROSS JOIN LATERAL jsonb_each(
    CASE WHEN jsonb_typeof(t.metadata #> '{sync,kinds}') = 'object'
      THEN t.metadata #> '{sync,kinds}' ELSE '{}'::jsonb END
  ) AS k(key, value)
  CROSS JOIN LATERAL (VALUES ('connections'), ('intake')) AS b(branch)
  CROSS JOIN LATERAL jsonb_each(
    CASE WHEN jsonb_typeof(k.value -> b.branch) = 'object'
      THEN k.value -> b.branch ELSE '{}'::jsonb END
  ) AS c(key, value)
  WHERE jsonb_typeof(t.metadata #> '{sync,kinds}') = 'object'
    AND jsonb_typeof(k.value) = 'object'
    AND jsonb_typeof(c.value) = 'object'
),
owned AS (
  SELECT br.tool_id, br.kind, s.id AS connection_id,
         max(CASE WHEN br.branch = 'connections' THEN br.value::text END)::jsonb AS state,
         max(CASE WHEN br.branch = 'intake' THEN br.value::text END)::jsonb AS intake
  FROM branches br
  JOIN "secrets" s
    ON s.id = CASE
      WHEN br.connection_key ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN br.connection_key::uuid
    END
  GROUP BY br.tool_id, br.kind, s.id
)
INSERT INTO "connection_sync_state" ("tool_id", "kind", "connection_id", "state", "intake")
SELECT tool_id, kind, connection_id, state, intake FROM owned
ON CONFLICT ("tool_id", "kind", "connection_id") DO UPDATE
  SET "state" = COALESCE("connection_sync_state"."state", EXCLUDED."state"),
      "intake" = COALESCE("connection_sync_state"."intake", EXCLUDED."intake");

-- Strip both branches from every tool row that still carries one.
UPDATE "tools" t
SET metadata = jsonb_set(t.metadata, '{sync,kinds}', (
  SELECT jsonb_object_agg(e.key, CASE
    WHEN jsonb_typeof(e.value) = 'object'
      THEN (e.value - 'connections') - 'intake'
    ELSE e.value END)
  FROM jsonb_each(t.metadata #> '{sync,kinds}') AS e(key, value)))
WHERE jsonb_typeof(t.metadata #> '{sync,kinds}') = 'object'
  AND EXISTS (
    SELECT 1 FROM jsonb_each(
      CASE WHEN jsonb_typeof(t.metadata #> '{sync,kinds}') = 'object'
        THEN t.metadata #> '{sync,kinds}' ELSE '{}'::jsonb END
    ) AS e(key, value)
    WHERE jsonb_typeof(e.value) = 'object'
      AND (e.value ? 'connections' OR e.value ? 'intake')
  );
