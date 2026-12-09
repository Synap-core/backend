-- Migration: 0492_property_index_value_guards.sql
--
-- Review finding ad5df5f3 on 0479 (the database keeps entity_property_index):
-- `synap_index_entity` copied a string property into `value_text` whole, and
-- `value_text` carries a btree index (property_def_id, value_text). A string
-- longer than a btree row may hold (about 2.7 KB; an 8 KB title, a pasted
-- body in a `title` or `status` field) made the trigger raise "index row size
-- exceeds maximum", so the ENTITY WRITE ITSELF failed. And a string that
-- looks like a number but overflows numeric ("1e999999" in a `number`
-- property) raised in the cast, with the same effect.
--
-- 0479 has run on pods, so it stays as it is: this re-creates the function.
--   synap_index_text(text)    the value as the index holds it: whole up to
--                             2000 bytes, else its first characters that fit
--                             in 2000 bytes (never a broken character). An
--                             equality filter on such a long value reads past
--                             the index (the JSONB path answers it).
--   synap_try_numeric(text)   the number, or NULL for anything that is not one
--                             (an overflow included), never an error.
-- No data moves: rows already written are valid; the next write of an
-- entity re-derives its rows through the new function. Idempotent.

CREATE OR REPLACE FUNCTION synap_index_text(v text) RETURNS text
  LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  r text;
BEGIN
  IF v IS NULL OR octet_length(v) <= 2000 THEN
    RETURN v;
  END IF;
  r := left(v, 2000);
  IF octet_length(r) > 2000 THEN
    r := left(r, (2000 * length(r)) / octet_length(r));
  END IF;
  WHILE octet_length(r) > 2000 LOOP
    r := left(r, length(r) - 1);
  END LOOP;
  RETURN r;
END $$;

CREATE OR REPLACE FUNCTION synap_try_numeric(v text) RETURNS numeric
  LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  IF v IS NULL OR v !~ '^\s*-?[0-9]+(\.[0-9]+)?([eE][-+]?[0-9]+)?\s*$' THEN
    RETURN NULL;
  END IF;
  RETURN trim(v)::numeric;
EXCEPTION WHEN others THEN
  RETURN NULL;
END $$;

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
              THEN synap_index_text(x.v #>> '{}') END,
         CASE WHEN d.value_type = 'number'
                   AND jsonb_typeof(x.v) IN ('number', 'string')
              THEN synap_try_numeric(x.v #>> '{}') END,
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
