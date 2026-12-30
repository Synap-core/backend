-- 0620: computed fields, kept by the pod itself.
--
-- Founder decisions D4-D6 (29 Dec 2026, pod document df4792f8, gap 2): a field
-- may be DECLARED computed (`property_defs.derived`, the closed grammar of
-- `@synap-core/types/derived`): a sum, count, min, max or latest over the
-- records of one kind that point at this one through a link field, or an add,
-- subtract or greatest of fields of the same record. The value is STORED in
-- `entities.properties`, so views sort and filter it, search embeds it and
-- goals count it, and the pod keeps it: nobody else writes it.
--
-- WHY THE DATABASE: as `workedIn` (0468) and the property index (0479), a
-- trigger catches every writer by construction (doors, imports, sync, bulk
-- paths). The application door still REFUSES a write to a computed field with
-- a sentence (`assertNoDerivedWrite`); the trigger is the floor under it: any
-- value another path sends is replaced by the computed one.
--
-- WHEN IT COMPUTES
--   - A record of a kind with computed fields: in the same statement, before
--     it is stored (`synap_derived_on_write`, BEFORE INSERT/UPDATE). Every
--     write of an invoice recomputes it from its payments, so a stale value
--     heals on its next write.
--   - A record another one reads (a payment of an invoice): its write marks
--     the invoice(s) it names, before AND after (a payment moved from A to B
--     marks both), in `derived_recompute` (`synap_derived_on_source_write`,
--     AFTER). Only when a field the declaration reads changed.
--   - The marked records are recomputed ONCE, at commit (a deferred
--     constraint trigger): an import of 500 payments in one transaction
--     recomputes each invoice once. The row is the dedup key.
--   - A term counted UNTIL a date (a holdback until its release) leaves a
--     timer row due at that date; the heal job (`derived-fields-heal`, every
--     minute) recomputes due rows in batches.
--   - A def that BECOMES computed (an update of the template, a define):
--     every record of its kind is queued for the heal job, never recomputed
--     inside the update's transaction (no recompute storm). The value a record
--     held is first copied into `keepPrevious` when the declaration names one
--     and that field is empty: a value never vanishes.
--
-- A RECOMPUTE THAT FAILS never fails the write that caused it: it raises a
-- WARNING and leaves the row for the heal job (backoff, `attempts`,
-- `last_error`), the last value standing.
--
-- STAMPED LIKE OTHER SERVER FACTS: straight into `properties`, no
-- `entity.update` event, `updated_at` untouched: a computed fact is not an
-- edit. The property index (0479) follows by itself.
--
-- Amounts: only JSON numbers are counted (as `entities.aggregate`); sums are
-- exact (numeric). A sum, min or max that names a currency gives NO value when
-- a counted record is in another currency, never a wrong number. A value that
-- cannot be computed is ABSENT (a subtract with no `from`, a greatest of
-- nothing, a computed input that is itself absent).
--
-- Idempotent: IF NOT EXISTS, CREATE OR REPLACE, DROP TRIGGER IF EXISTS.

ALTER TABLE "property_defs" ADD COLUMN IF NOT EXISTS "derived" jsonb;

CREATE INDEX IF NOT EXISTS "property_defs_derived_kind_idx"
  ON "property_defs" ((derived ->> 'kind'))
  WHERE derived IS NOT NULL;

-- The records that point at a record through a link field:
-- `properties @> {"payment-invoice": "<id>"}`.
CREATE INDEX IF NOT EXISTS "entities_properties_path_idx"
  ON "entities" USING gin ("properties" jsonb_path_ops);

CREATE TABLE IF NOT EXISTS "derived_recompute" (
  "entity_id"  uuid        PRIMARY KEY,
  "at_commit"  boolean     NOT NULL DEFAULT false,
  "due_at"     timestamptz NOT NULL DEFAULT now(),
  "attempts"   integer     NOT NULL DEFAULT 0,
  "last_error" text
);
CREATE INDEX IF NOT EXISTS "derived_recompute_due_idx"
  ON "derived_recompute" ("due_at")
  WHERE NOT at_commit;

-- A JSON number as numeric, else NULL (as `entities.aggregate` counts).
CREATE OR REPLACE FUNCTION synap_derived_num(v jsonb) RETURNS numeric
  LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN jsonb_typeof(v) = 'number' THEN (v #>> '{}')::numeric END
$$;

-- The computed defs a record of `p_profile` in `p_workspace` carries: its
-- kind's and its ancestors' linked defs, through the workspace's overlay lens
-- (an overlay wins over the base def of the same slug).
CREATE OR REPLACE FUNCTION synap_derived_defs(p_profile uuid, p_workspace uuid)
  RETURNS TABLE (slug text, spec jsonb)
  LANGUAGE sql STABLE AS $$
  WITH RECURSIVE chain AS (
    SELECT id, parent_profile_id, 0 AS depth FROM profiles WHERE id = p_profile
    UNION ALL
    SELECT p.id, p.parent_profile_id, c.depth + 1
      FROM profiles p JOIN chain c ON p.id = c.parent_profile_id
     WHERE c.depth < 16
  )
  SELECT DISTINCT ON (pd.slug) pd.slug, pd.derived
    FROM chain c
    JOIN profile_properties pp ON pp.profile_id = c.id
    JOIN property_defs pd ON pd.id = pp.property_def_id
   WHERE pd.derived IS NOT NULL
     AND (pd.workspace_id IS NULL OR pd.workspace_id = p_workspace)
   ORDER BY pd.slug, (pd.workspace_id IS NULL), c.depth, pd.id
$$;

-- The records of `p_kind` that point at `p_id` through `p_link` and pass
-- `p_where` (every field holds one of its values; null matches empty).
CREATE OR REPLACE FUNCTION synap_derived_sources(
  p_id uuid, p_kind text, p_link text, p_where jsonb
) RETURNS TABLE (props jsonb, created_at timestamptz, id uuid)
  LANGUAGE sql STABLE AS $$
  SELECT c.properties, c.created_at, c.id
    FROM entities c
   WHERE c.type = p_kind
     AND c.deleted_at IS NULL
     AND c.properties @> jsonb_build_object(p_link, p_id::text)
     AND NOT EXISTS (
       SELECT 1 FROM jsonb_each(coalesce(p_where, '{}'::jsonb)) w(k, vals)
        WHERE NOT (
          EXISTS (SELECT 1 FROM jsonb_array_elements(w.vals) x
                   WHERE jsonb_typeof(x) <> 'null' AND c.properties -> w.k = x)
          OR (w.vals @> '[null]'::jsonb
              AND (c.properties -> w.k IS NULL OR jsonb_typeof(c.properties -> w.k) = 'null'))
        )
     )
$$;

-- One value over the records that point at `p_id`; NULL = absent.
CREATE OR REPLACE FUNCTION synap_derived_across(p_id uuid, p_props jsonb, p_spec jsonb)
  RETURNS jsonb
  LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_kind  text := p_spec ->> 'kind';
  v_link  text := p_spec ->> 'link';
  v_field text := p_spec ->> 'field';
  v_by    text := p_spec ->> 'by';
  v_op    text := p_spec ->> 'op';
  v_where jsonb := p_spec -> 'where';
  v_cur_field text := p_spec #>> '{currency,field}';
  v_cur_from  text := p_spec #>> '{currency,from}';
  v_mine text;
  v_result jsonb;
BEGIN
  IF v_kind IS NULL OR v_link IS NULL THEN
    RETURN NULL;
  END IF;
  IF v_op = 'count' THEN
    SELECT to_jsonb(count(*)) INTO v_result
      FROM synap_derived_sources(p_id, v_kind, v_link, v_where);
    RETURN v_result;
  END IF;
  IF v_field IS NULL THEN
    RETURN NULL;
  END IF;

  IF v_cur_field IS NOT NULL AND v_cur_from IS NOT NULL AND v_op IN ('sum', 'min', 'max') THEN
    v_mine := nullif(p_props ->> v_cur_field, '');
    IF v_mine IS NOT NULL AND EXISTS (
      SELECT 1 FROM synap_derived_sources(p_id, v_kind, v_link, v_where) r
       WHERE synap_derived_num(r.props -> v_field) IS NOT NULL
         AND nullif(r.props ->> v_cur_from, '') IS NOT NULL
         AND r.props ->> v_cur_from <> v_mine
    ) THEN
      RETURN NULL;
    END IF;
  END IF;

  IF v_op = 'sum' THEN
    SELECT to_jsonb(coalesce(sum(synap_derived_num(r.props -> v_field)), 0)) INTO v_result
      FROM synap_derived_sources(p_id, v_kind, v_link, v_where) r;
  ELSIF v_op = 'min' THEN
    SELECT to_jsonb(min(synap_derived_num(r.props -> v_field))) INTO v_result
      FROM synap_derived_sources(p_id, v_kind, v_link, v_where) r;
  ELSIF v_op = 'max' THEN
    SELECT to_jsonb(max(synap_derived_num(r.props -> v_field))) INTO v_result
      FROM synap_derived_sources(p_id, v_kind, v_link, v_where) r;
  ELSIF v_op = 'latest' THEN
    SELECT r.props -> v_field INTO v_result
      FROM synap_derived_sources(p_id, v_kind, v_link, v_where) r
     WHERE r.props -> v_field IS NOT NULL
       AND jsonb_typeof(r.props -> v_field) <> 'null'
       AND (v_by IS NULL OR synap_try_timestamptz(r.props ->> v_by) IS NOT NULL)
     ORDER BY CASE WHEN v_by IS NULL THEN r.created_at
                   ELSE synap_try_timestamptz(r.props ->> v_by) END DESC,
              r.created_at DESC, r.id DESC
     LIMIT 1;
  END IF;
  IF v_result IS NULL OR jsonb_typeof(v_result) = 'null' THEN
    RETURN NULL;
  END IF;
  RETURN v_result;
END $$;

-- `p_props` with every computed field of the record recomputed (absent when it
-- cannot be computed). A term counted until a future date leaves a timer.
CREATE OR REPLACE FUNCTION synap_derived_compute(
  p_id uuid, p_profile uuid, p_workspace uuid, p_props jsonb
) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE AS $$
DECLARE
  v_props jsonb := coalesce(p_props, '{}'::jsonb);
  v_defs jsonb;
  v_def record;
  v_val jsonb;
  v_pending text[];
  v_derived text[];
  v_done boolean;
  v_pass integer := 0;
  v_terms jsonb;
  v_term jsonb;
  v_field text;
  v_until text;
  v_date timestamptz;
  v_n numeric;
  v_nums numeric[];
  v_absent boolean;
  v_waits boolean;
  v_i integer;
BEGIN
  IF p_profile IS NULL THEN
    RETURN v_props;
  END IF;
  SELECT coalesce(jsonb_object_agg(d.slug, d.spec), '{}'::jsonb)
    INTO v_defs FROM synap_derived_defs(p_profile, p_workspace) d;
  IF v_defs = '{}'::jsonb THEN
    RETURN v_props;
  END IF;

  -- No writer's value survives: every computed key is re-derived.
  SELECT array_agg(k) INTO v_derived FROM jsonb_object_keys(v_defs) k;
  v_props := v_props - v_derived;

  -- Across records first: they read other records only.
  FOR v_def IN SELECT key, value FROM jsonb_each(v_defs)
                WHERE value ->> 'op' IN ('sum', 'count', 'min', 'max', 'latest') LOOP
    v_val := synap_derived_across(p_id, v_props, v_def.value);
    IF v_val IS NOT NULL THEN
      v_props := v_props || jsonb_build_object(v_def.key, v_val);
    END IF;
  END LOOP;

  -- Same record, in dependency order: a def waits while a term names a
  -- same-record def not computed yet. Declared chains are acyclic (refused
  -- when declared); a cycle that slipped in is left absent.
  SELECT coalesce(array_agg(key), '{}') INTO v_pending FROM jsonb_each(v_defs)
   WHERE value ->> 'op' IN ('add', 'subtract', 'greatest');
  WHILE cardinality(v_pending) > 0 AND v_pass <= cardinality(v_pending) LOOP
    v_pass := v_pass + 1;
    v_done := false;
    FOREACH v_field IN ARRAY v_pending LOOP
      v_def := NULL;
      SELECT v_field AS key, v_defs -> v_field AS value INTO v_def;
      v_terms := CASE WHEN v_def.value ->> 'op' = 'subtract'
                      THEN jsonb_build_array(v_def.value -> 'from') || (v_def.value -> 'minus')
                      ELSE v_def.value -> 'of' END;
      -- Wait for a same-record def still pending.
      v_waits := false;
      FOR v_term IN SELECT x FROM jsonb_array_elements(v_terms) x LOOP
        IF (CASE WHEN jsonb_typeof(v_term) = 'string' THEN v_term #>> '{}'
                 ELSE v_term ->> 'field' END) = ANY (v_pending) THEN
          v_waits := true;
        END IF;
      END LOOP;
      CONTINUE WHEN v_waits;

      v_nums := ARRAY[]::numeric[];
      v_absent := false;
      FOR v_term IN SELECT x FROM jsonb_array_elements(v_terms) x LOOP
        IF jsonb_typeof(v_term) = 'string' THEN
          v_until := NULL;
          v_term := jsonb_build_object('field', v_term);
        ELSE
          v_until := v_term ->> 'until';
        END IF;
        v_val := v_props -> (v_term ->> 'field');
        -- A computed input that is absent cannot be counted as 0.
        IF (v_term ->> 'field') = ANY (v_derived) AND v_val IS NULL THEN
          v_absent := true;
        END IF;
        v_n := synap_derived_num(v_val);
        IF v_until IS NOT NULL THEN
          v_date := synap_try_timestamptz(v_props ->> v_until);
          IF v_date IS NOT NULL AND v_date <= now() THEN
            v_n := CASE WHEN v_n IS NULL THEN NULL ELSE 0 END;
          ELSIF v_date IS NOT NULL THEN
            INSERT INTO derived_recompute (entity_id, at_commit, due_at)
            VALUES (p_id, false, v_date)
            ON CONFLICT (entity_id) DO UPDATE
              SET due_at = least(derived_recompute.due_at, EXCLUDED.due_at)
              WHERE NOT derived_recompute.at_commit;
          END IF;
        END IF;
        v_nums := v_nums || v_n;
      END LOOP;

      v_val := NULL;
      IF NOT v_absent THEN
        IF v_def.value ->> 'op' = 'subtract' THEN
          IF v_nums[1] IS NOT NULL THEN
            v_n := v_nums[1];
            FOR v_i IN 2 .. cardinality(v_nums) LOOP
              v_n := v_n - coalesce(v_nums[v_i], 0);
            END LOOP;
            v_val := to_jsonb(v_n);
          END IF;
        ELSIF v_def.value ->> 'op' = 'add' THEN
          SELECT to_jsonb(sum(x)) INTO v_val FROM unnest(v_nums) x;
        ELSE
          SELECT to_jsonb(max(x)) INTO v_val FROM unnest(v_nums) x;
        END IF;
      END IF;
      IF v_val IS NOT NULL AND jsonb_typeof(v_val) <> 'null' THEN
        v_props := v_props || jsonb_build_object(v_field, v_val);
      END IF;
      v_pending := array_remove(v_pending, v_field);
      v_done := true;
    END LOOP;
    EXIT WHEN NOT v_done;
  END LOOP;
  RETURN v_props;
END $$;

-- Recompute one record now; only a changed bag is written. A failure leaves
-- the row for the heal job (backoff) and the last value standing.
CREATE OR REPLACE FUNCTION synap_derived_refresh(p_id uuid, p_attempts integer DEFAULT 0)
  RETURNS void
  LANGUAGE plpgsql AS $$
DECLARE
  v_row record;
  v_next jsonb;
BEGIN
  BEGIN
    SELECT id, profile_id, workspace_id, properties, deleted_at INTO v_row
      FROM entities WHERE id = p_id FOR UPDATE;
    IF NOT FOUND OR v_row.deleted_at IS NOT NULL THEN
      RETURN;
    END IF;
    v_next := synap_derived_compute(v_row.id, v_row.profile_id, v_row.workspace_id, v_row.properties);
    IF v_next IS DISTINCT FROM v_row.properties THEN
      UPDATE entities SET properties = v_next WHERE id = p_id;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'computed fields: recompute of % failed: %', p_id, SQLERRM;
    INSERT INTO derived_recompute (entity_id, at_commit, due_at, attempts, last_error)
    VALUES (p_id, false,
            now() + make_interval(mins => least(1440, 5 * power(2, least(p_attempts, 8))::int)),
            p_attempts + 1, SQLERRM)
    ON CONFLICT (entity_id) DO UPDATE
      SET attempts = EXCLUDED.attempts, last_error = EXCLUDED.last_error,
          due_at = greatest(derived_recompute.due_at, EXCLUDED.due_at)
      WHERE NOT derived_recompute.at_commit;
  END;
END $$;

-- BEFORE a record is stored: its computed fields, from the truth.
CREATE OR REPLACE FUNCTION synap_derived_on_write() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.profile_id IS NULL
     OR NOT EXISTS (SELECT 1 FROM property_defs WHERE derived IS NOT NULL) THEN
    RETURN NEW;
  END IF;
  BEGIN
    NEW.properties := synap_derived_compute(NEW.id, NEW.profile_id, NEW.workspace_id, NEW.properties);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'computed fields: compute of % failed: %', NEW.id, SQLERRM;
    INSERT INTO derived_recompute (entity_id, at_commit, due_at, last_error)
    VALUES (NEW.id, false, now(), SQLERRM)
    ON CONFLICT (entity_id) DO NOTHING;
  END;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_entities_derived_compute ON entities;
CREATE TRIGGER trg_entities_derived_compute
  BEFORE INSERT OR UPDATE OF properties, profile_id, workspace_id ON entities
  FOR EACH ROW EXECUTE FUNCTION synap_derived_on_write();

-- AFTER a record another one reads is written: mark the records it names
-- (before and after), when a field the declaration reads changed.
CREATE OR REPLACE FUNCTION synap_derived_on_source_write() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  v_spec jsonb;
  v_link text;
  v_keys text[];
  v_targets text[];
  v_target text;
  v_old jsonb := CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE OLD.properties END;
  v_new jsonb := CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE NEW.properties END;
  v_types text[];
BEGIN
  v_types := ARRAY[
    CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE OLD.type END,
    CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE NEW.type END
  ];
  FOR v_spec IN
    SELECT pd.derived FROM property_defs pd
     WHERE pd.derived IS NOT NULL
       AND pd.derived ->> 'kind' = ANY (v_types)
  LOOP
    v_link := v_spec ->> 'link';
    IF v_link IS NULL THEN
      CONTINUE;
    END IF;
    IF TG_OP = 'UPDATE'
       AND OLD.type IS NOT DISTINCT FROM NEW.type
       AND OLD.deleted_at IS NOT DISTINCT FROM NEW.deleted_at THEN
      v_keys := ARRAY[v_link, v_spec ->> 'field', v_spec ->> 'by', v_spec #>> '{currency,from}']
                || coalesce(ARRAY(SELECT jsonb_object_keys(coalesce(v_spec -> 'where', '{}'::jsonb))), '{}');
      CONTINUE WHEN NOT EXISTS (
        SELECT 1 FROM unnest(v_keys) k
         WHERE k IS NOT NULL AND (v_old -> k) IS DISTINCT FROM (v_new -> k)
      );
    END IF;
    v_targets := ARRAY[v_old ->> v_link, v_new ->> v_link];
    FOREACH v_target IN ARRAY v_targets LOOP
      CONTINUE WHEN v_target IS NULL
        OR v_target !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
      INSERT INTO derived_recompute (entity_id, at_commit, due_at)
      VALUES (v_target::uuid, true, now())
      ON CONFLICT (entity_id) DO UPDATE
        SET at_commit = true, due_at = now()
        WHERE NOT derived_recompute.at_commit;
    END LOOP;
  END LOOP;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS trg_entities_derived_sources ON entities;
CREATE TRIGGER trg_entities_derived_sources
  AFTER INSERT OR DELETE OR UPDATE OF properties, type, profile_id, deleted_at ON entities
  FOR EACH ROW EXECUTE FUNCTION synap_derived_on_source_write();

-- AT COMMIT: each marked record once.
CREATE OR REPLACE FUNCTION synap_derived_at_commit() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  v_attempts integer;
BEGIN
  DELETE FROM derived_recompute
   WHERE entity_id = NEW.entity_id AND at_commit
  RETURNING attempts INTO v_attempts;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  -- Rounds at commit run one after another (each at trigger depth 1), so a
  -- cycle the define door did not see is caught by counting them: past the
  -- cap, the rest goes to the heal job rather than loop.
  PERFORM set_config('synap.derived_rounds',
    (coalesce(nullif(current_setting('synap.derived_rounds', true), ''), '0')::int + 1)::text,
    true);
  IF current_setting('synap.derived_rounds', true)::int > 20000 THEN
    RAISE WARNING 'computed fields: too many recomputes in one transaction at %', NEW.entity_id;
    INSERT INTO derived_recompute (entity_id, at_commit, due_at, attempts, last_error)
    VALUES (NEW.entity_id, false, now() + interval '5 minutes', v_attempts + 1, 'too many recomputes in one transaction')
    ON CONFLICT (entity_id) DO NOTHING;
    RETURN NULL;
  END IF;
  PERFORM synap_derived_refresh(NEW.entity_id, v_attempts);
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS trg_derived_recompute_at_commit ON derived_recompute;
CREATE CONSTRAINT TRIGGER trg_derived_recompute_at_commit
  AFTER INSERT OR UPDATE ON derived_recompute
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (NEW.at_commit)
  EXECUTE FUNCTION synap_derived_at_commit();

-- The heal job's batch: due rows, oldest first, never two workers on one row.
CREATE OR REPLACE FUNCTION synap_derived_heal(p_limit integer)
  RETURNS integer
  LANGUAGE plpgsql AS $$
DECLARE
  v_row record;
  v_count integer := 0;
BEGIN
  FOR v_row IN
    SELECT entity_id, attempts FROM derived_recompute
     WHERE NOT at_commit AND due_at <= now()
     ORDER BY due_at
     LIMIT p_limit
     FOR UPDATE SKIP LOCKED
  LOOP
    DELETE FROM derived_recompute WHERE entity_id = v_row.entity_id AND NOT at_commit;
    PERFORM synap_derived_refresh(v_row.entity_id, v_row.attempts);
    v_count := v_count + 1;
  END LOOP;
  RETURN v_count;
END $$;

-- A def that BECOMES computed (or changes how it computes), or is linked to a
-- kind: keep the values records held (`keepPrevious`), then queue every record
-- of the kind for the heal job.
CREATE OR REPLACE FUNCTION synap_derived_queue_kind(
  p_profile uuid, p_workspace uuid, p_slug text, p_keep text
) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  IF p_profile IS NULL THEN
    RETURN;
  END IF;
  IF p_keep IS NOT NULL THEN
    UPDATE entities e
       SET properties = e.properties || jsonb_build_object(p_keep, e.properties -> p_slug)
     WHERE e.profile_id = p_profile
       AND (p_workspace IS NULL OR e.workspace_id = p_workspace)
       AND e.properties ? p_slug
       AND jsonb_typeof(e.properties -> p_slug) <> 'null'
       AND (NOT e.properties ? p_keep OR jsonb_typeof(e.properties -> p_keep) = 'null');
  END IF;
  INSERT INTO derived_recompute (entity_id, at_commit, due_at)
  SELECT e.id, false, now()
    FROM entities e
   WHERE e.profile_id = p_profile
     AND e.deleted_at IS NULL
     AND (p_workspace IS NULL OR e.workspace_id = p_workspace)
  ON CONFLICT (entity_id) DO NOTHING;
END $$;

CREATE OR REPLACE FUNCTION synap_derived_on_def_write() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.derived IS NOT DISTINCT FROM OLD.derived THEN
    RETURN NULL;
  END IF;
  IF NEW.derived IS NULL THEN
    RETURN NULL;
  END IF;
  PERFORM synap_derived_queue_kind(
    NEW.profile_id, NEW.workspace_id, NEW.slug,
    CASE WHEN TG_OP = 'INSERT' OR OLD.derived IS NULL THEN NEW.derived ->> 'keepPrevious' END
  );
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS trg_property_defs_derived ON property_defs;
CREATE TRIGGER trg_property_defs_derived
  AFTER INSERT OR UPDATE OF derived ON property_defs
  FOR EACH ROW EXECUTE FUNCTION synap_derived_on_def_write();

CREATE OR REPLACE FUNCTION synap_derived_on_link() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  v_def record;
BEGIN
  SELECT slug, workspace_id, derived INTO v_def
    FROM property_defs WHERE id = NEW.property_def_id AND derived IS NOT NULL;
  IF FOUND THEN
    PERFORM synap_derived_queue_kind(NEW.profile_id, v_def.workspace_id, v_def.slug, NULL);
  END IF;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS trg_profile_properties_derived ON profile_properties;
CREATE TRIGGER trg_profile_properties_derived
  AFTER INSERT ON profile_properties
  FOR EACH ROW EXECUTE FUNCTION synap_derived_on_link();
