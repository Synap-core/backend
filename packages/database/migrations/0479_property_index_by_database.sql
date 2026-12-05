-- Migration: 0479_property_index_by_database.sql
--
-- THE DATABASE KEEPS `entity_property_index` (finding d3cd0451, review of
-- backend#1577). The index is a projection of `entities.properties`; it was
-- written by application code after the entity write, fire-and-forget, so
-- every writer that patched `entities.properties` another way (the calendar
-- sync's raw-SQL reschedule, conversions, verb write-back, webhooks) left it
-- stale: a rescheduled event stayed on its old date in the time window and in
-- every indexed date filter. Now an AFTER INSERT / UPDATE trigger on
-- `entities` re-derives the entity's rows in the SAME statement, through ONE
-- door, `synap_index_entity(id)`: every writer keeps the index, a reader sees
-- it after the write, and two concurrent updates of one entity serialize on
-- its row lock, so the older value can never win. No application code writes
-- the index (guard `property-index-one-writer`).
--
--   synap_try_timestamptz(text)  ONE parser rule for a stored date: NULL for
--                                anything that is not a real date (2026-02-30
--                                too), and a string with no offset is read in
--                                UTC, whatever the session's zone.
--   synap_try_day(text)          the DAY of an all-day value: a stored date
--                                with no time part ("2026-12-12"), else NULL.
--   value_day                    that day on the index row, so a window read
--                                in a person's zone places an all-day value on
--                                its own day (it is not an instant).
--   synap_property_is_indexed    the rule: a date its kind gives a temporal
--                                role, or a property indexed by name. Mirrors
--                                `isIndexedProperty` (property-index-service.ts),
--                                pinned equal by a parity test.
--   synap_indexed_defs           the entity's indexed properties: its profile
--                                and ancestors' links, through its workspace's
--                                overlay lens; a slug's def from the root-most
--                                profile, its role from the nearest one (as
--                                `getEffectiveProperties`).
--   synap_index_entity(id)       the one door: lock the entity row, delete its
--                                rows, insert the typed values.
--
-- Then every entity is re-derived once: the drift the old writers left is
-- repaired, and `value_day` is filled. Idempotent.

CREATE OR REPLACE FUNCTION synap_try_timestamptz(v text) RETURNS timestamptz
  LANGUAGE plpgsql STABLE SET timezone TO 'UTC' AS $$
BEGIN
  IF v IS NULL OR v !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' THEN
    RETURN NULL;
  END IF;
  RETURN v::timestamptz;
EXCEPTION WHEN others THEN
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION synap_try_day(v text) RETURNS date
  LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  IF v IS NULL OR v !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
    RETURN NULL;
  END IF;
  RETURN v::date;
EXCEPTION WHEN others THEN
  RETURN NULL;
END $$;

ALTER TABLE "entity_property_index" ADD COLUMN IF NOT EXISTS "value_day" date;

CREATE OR REPLACE FUNCTION synap_property_is_indexed(p_slug text, p_value_type text, p_role text)
  RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT (p_role IS NOT NULL AND p_value_type = 'date')
      OR p_slug = ANY (ARRAY['title', 'status', 'priority', 'assignee', 'email', 'discord-handle'])
$$;

CREATE OR REPLACE FUNCTION synap_indexed_defs(p_profile uuid, p_workspace uuid)
  RETURNS TABLE (def_id uuid, slug text, value_type text)
  LANGUAGE sql STABLE AS $$
  WITH RECURSIVE chain AS (
    SELECT id, parent_profile_id, 0 AS depth FROM profiles WHERE id = p_profile
    UNION ALL
    SELECT p.id, p.parent_profile_id, c.depth + 1
      FROM profiles p JOIN chain c ON p.id = c.parent_profile_id
     WHERE c.depth < 16
  ),
  linked AS (
    SELECT pd.id AS def_id, pd.slug, pd.value_type, pp.temporal_role,
           pp.display_order, c.depth
      FROM chain c
      JOIN profile_properties pp ON pp.profile_id = c.id
      JOIN property_defs pd ON pd.id = pp.property_def_id
     WHERE pd.workspace_id IS NULL OR pd.workspace_id = p_workspace
  ),
  def_of AS (
    SELECT DISTINCT ON (slug) slug, def_id, value_type
      FROM linked
     ORDER BY slug, depth DESC, display_order, def_id
  ),
  role_of AS (
    SELECT DISTINCT ON (slug) slug, temporal_role
      FROM linked
     WHERE temporal_role IS NOT NULL
     ORDER BY slug, depth ASC, display_order, def_id
  )
  SELECT d.def_id, d.slug, d.value_type
    FROM def_of d
    LEFT JOIN role_of r ON r.slug = d.slug
   WHERE synap_property_is_indexed(d.slug, d.value_type, r.temporal_role)
$$;

CREATE OR REPLACE FUNCTION synap_index_entity(p_entity uuid) RETURNS void
  LANGUAGE plpgsql AS $$
DECLARE
  e_profile uuid;
  e_workspace uuid;
  e_props jsonb;
  e_deleted timestamptz;
BEGIN
  SELECT profile_id, workspace_id, properties, deleted_at
    INTO e_profile, e_workspace, e_props, e_deleted
    FROM entities WHERE id = p_entity FOR UPDATE;
  DELETE FROM entity_property_index WHERE entity_id = p_entity;
  -- A record with no kind, a deleted one or a missing one has no rows.
  IF e_profile IS NULL OR e_deleted IS NOT NULL OR e_props IS NULL THEN
    RETURN;
  END IF;
  INSERT INTO entity_property_index (
    entity_id, property_def_id, value_text, value_num, value_bool,
    value_ts, value_day, value_entity_id, value_jsonb)
  SELECT p_entity, d.def_id,
         CASE WHEN d.value_type IN ('string', 'entity_id')
                   AND jsonb_typeof(x.v) IN ('string', 'number', 'boolean')
              THEN x.v #>> '{}' END,
         CASE WHEN d.value_type = 'number' AND jsonb_typeof(x.v) = 'number'
              THEN (x.v #>> '{}')::numeric
              WHEN d.value_type = 'number' AND jsonb_typeof(x.v) = 'string'
                   AND (x.v #>> '{}') ~ '^\s*-?[0-9]+(\.[0-9]+)?([eE][-+]?[0-9]+)?\s*$'
              THEN trim(x.v #>> '{}')::numeric END,
         CASE WHEN d.value_type = 'boolean' AND jsonb_typeof(x.v) = 'boolean'
              THEN (x.v #>> '{}')::boolean END,
         CASE WHEN d.value_type = 'date'
              THEN synap_try_timestamptz(x.v #>> '{}') END,
         CASE WHEN d.value_type = 'date'
              THEN synap_try_day(x.v #>> '{}') END,
         CASE WHEN d.value_type = 'entity_id'
                   AND (x.v #>> '{}') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              THEN (x.v #>> '{}')::uuid END,
         CASE WHEN d.value_type NOT IN ('string', 'number', 'boolean', 'date', 'entity_id')
              THEN x.v END
    FROM synap_indexed_defs(e_profile, e_workspace) d
    CROSS JOIN LATERAL (SELECT e_props -> d.slug AS v) x
   WHERE x.v IS NOT NULL
     AND jsonb_typeof(x.v) <> 'null'
     AND (d.value_type <> 'date' OR synap_try_timestamptz(x.v #>> '{}') IS NOT NULL)
     AND (d.value_type NOT IN ('string', 'entity_id', 'number', 'boolean')
          OR jsonb_typeof(x.v) IN ('string', 'number', 'boolean'))
  ON CONFLICT (entity_id, property_def_id) DO UPDATE
     SET value_text = EXCLUDED.value_text, value_num = EXCLUDED.value_num,
         value_bool = EXCLUDED.value_bool, value_ts = EXCLUDED.value_ts,
         value_day = EXCLUDED.value_day,
         value_entity_id = EXCLUDED.value_entity_id,
         value_jsonb = EXCLUDED.value_jsonb;
END $$;

CREATE OR REPLACE FUNCTION synap_entities_keep_property_index() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  PERFORM synap_index_entity(NEW.id);
  RETURN NULL;
END $$;

CREATE OR REPLACE TRIGGER entities_property_index_insert
  AFTER INSERT ON entities
  FOR EACH ROW EXECUTE FUNCTION synap_entities_keep_property_index();

CREATE OR REPLACE TRIGGER entities_property_index_update
  AFTER UPDATE OF properties, profile_id, workspace_id, deleted_at ON entities
  FOR EACH ROW
  WHEN (OLD.properties IS DISTINCT FROM NEW.properties
        OR OLD.profile_id IS DISTINCT FROM NEW.profile_id
        OR OLD.workspace_id IS DISTINCT FROM NEW.workspace_id
        OR OLD.deleted_at IS DISTINCT FROM NEW.deleted_at)
  EXECUTE FUNCTION synap_entities_keep_property_index();

-- Repair the drift the application writers left, and fill value_day.
SELECT synap_index_entity(id) FROM entities;
