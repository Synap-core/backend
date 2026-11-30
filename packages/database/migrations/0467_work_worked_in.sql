-- 0467: a work names the client conversations that worked it (`workedIn`).
--
-- Founder, 30 Nov 2026 (cockpit plan 488556d7, option A): "we store that
-- session ID of Claude Code, so we use it to show what is connected to the
-- same Claude Code session". A WORK is any entity a focus session takes as its
-- SUBJECT (`focus_sessions.subject_entity_id`; a `devplane_feature` under
-- "Ship a change" first). Each one carries two SERVER-DERIVED properties:
--
--   workedIn     text   `<harness>:<conversationId>` of the conversation that
--                       most recently STARTED a session on it (e.g.
--                       `claude-code:3ea0b8f5-…`). The stable group key: one
--                       kanban column = one Claude Code session.
--   workedInAll  jsonb  every such conversation, newest first (a filter
--                       `contains <id>` finds every work it touched).
--
-- Empty cases, never folded into one another:
--   - no session OF THE ENTITY'S OWNER ever took it as subject: both keys
--     ABSENT — nothing to measure (a colleague's session on a work you own is
--     not counted, see below);
--   - sessions took it, but neither they nor their ancestors named a
--     conversation (a person's session in the browser, a key-scoped client):
--     `workedIn: null`, `workedInAll` absent — worked, conversation not
--     recorded. Never an empty list that reads as "nobody worked it";
--   - a refresh that FAILS (a deadlock victim, a lock timeout) leaves the
--     last value as it was and raises a WARNING: it never blanks the value and
--     never fails the session write. The value can then be stale until the
--     work's next session transition; `SELECT synap_refresh_worked_in(...)`
--     (the backfill statement at the end) re-derives any set at will.
--   - a lane's work reads `workedIn: null` between the lane's row and its
--     `spawned_from` edge (two writes); the edge's trigger then derives it.
--
-- WHERE A SESSION'S CONVERSATION COMES FROM: `metadata.clientKey`
-- (`key:<apiKeyId>|conv:<harness>:<id>`, stamped at start or on attach,
-- `services/focus-sessions/session-client-binding.ts`). A lane started in its
-- lead's process is deliberately NOT stamped with the lead's key, so the
-- derivation walks UP `session --spawned_from--> session` edges (`links`,
-- `utils/session-spawn.ts`; depth cap 16) to the nearest session that names
-- one. The grammar is `parseRunnerClientKey` (session-runners.ts) mirrored in
-- SQL, pinned equal by `worked-in.pglite.test.ts`.
--
-- WHY A TRIGGER: ~18 code paths write `subject_entity_id`; a row trigger
-- catches every writer by construction (0277, founder decision B). It fires
-- only on the transitions that change the answer: a session inserted with a
-- subject, its subject or its `clientKey` changed, a session deleted, and a
-- `spawned_from` session edge added or removed (a lane's edge is written after
-- its row). Each refreshes the subjects of that session AND its descendants
-- (a lead re-attached to a new conversation re-derives its lanes' works).
--
-- WHY STORED: saved views FILTER on the server over stored properties only
-- (`view-filter-compiler.ts`) and kanban GROUPS on the client over
-- `entity.properties[slug]` (KanbanAdapter): a value computed at read time
-- would be invisible to both. Stamped like the other machine-written facts
-- (`services/connectors/linkedin-reach.ts`): straight into `properties`, no
-- `entity.update` event, `updated_at` and `version` untouched — a derived
-- fact is not an edit. `PropertyValidationService` never reports these keys as
-- unmodeled (`SERVER_DERIVED_PROPERTY_KEYS`, `utils/worked-in.ts`).
--
-- Only sessions OWNED BY THE ENTITY'S OWNER count, and a walk up never
-- crosses to another owner's session: a colleague's conversation id is never
-- written onto a work they do not own. Anyone who can read the work reads its
-- owner's conversation ids (opaque harness ids, no content).
--
-- READ-ONLY FOR EVERY WRITER, by construction: a BEFORE trigger on `entities`
-- keeps the stored keys whatever another write sends (an entity update door
-- re-writes the whole bag it read: without the trigger, a stamp landing
-- between its read and its write was lost) and strips them from an insert.
-- Only `synap_refresh_worked_in` writes them, behind the transaction-local
-- flag `synap.worked_in_refresh`.
--
-- Idempotent: CREATE OR REPLACE FUNCTION + DROP TRIGGER IF EXISTS; the
-- backfill at the end recomputes from the truth, so a re-run converges.

-- The conversation a client key names, `<harness>:<id>`, or NULL. Mirrors
-- `parseRunnerClientKey`: `^key:<36 hex/dash>|conv:` case-insensitively, then
-- a lowercase harness `[a-z][a-z0-9-]{0,31}` and a non-empty id; JavaScript's
-- `.` never matches a line break, so a key carrying one names nothing.
CREATE OR REPLACE FUNCTION synap_conversation_of_client_key(p_client_key text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN x.m IS NULL THEN NULL
    ELSE x.m[1] || ':' || x.m[2]
  END
  FROM (
    SELECT CASE
      WHEN p_client_key IS NULL
        OR p_client_key ~ ('[' || chr(10) || chr(13) || chr(8232) || chr(8233) || ']')
        THEN NULL
      ELSE regexp_match(
        p_client_key,
        '^[Kk][Ee][Yy]:[0-9A-Fa-f-]{36}\|[Cc][Oo][Nn][Vv]:([a-z][a-z0-9-]{0,31}):(.+)$'
      )
    END AS m
  ) AS x
$$;

-- Recompute `workedIn` / `workedInAll` on these entities from the truth.
-- Writes only a row whose properties change.
CREATE OR REPLACE FUNCTION synap_refresh_worked_in(p_entity_ids uuid[])
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  IF p_entity_ids IS NULL OR cardinality(p_entity_ids) = 0 THEN
    RETURN;
  END IF;

  -- Lock the rows in ONE order, so two overlapping refreshes (a lead
  -- re-attached while its lane is inserted) never deadlock on each other.
  PERFORM 1
  FROM entities
  WHERE id = ANY (p_entity_ids)
  ORDER BY id
  FOR UPDATE;

  PERFORM set_config('synap.worked_in_refresh', 'on', true);

  WITH RECURSIVE
  targets AS (
    SELECT e.id, e.user_id, e.properties
    FROM entities e
    WHERE e.id = ANY (p_entity_ids)
      AND e.deleted_at IS NULL
  ),
  subject_sessions AS (
    SELECT
      fs.id AS origin,
      fs.subject_entity_id AS entity_id,
      coalesce(fs.started_at, fs.created_at) AS started_at
    FROM focus_sessions fs
    JOIN targets t ON t.id = fs.subject_entity_id AND t.user_id = fs.user_id
  ),
  -- Walk UP from each subject session while the session in hand names no
  -- conversation, never to another owner's session.
  chain AS (
    SELECT s.origin, s.origin AS session_id, 0 AS depth
    FROM subject_sessions s
    UNION ALL
    SELECT c.origin, parent.id, c.depth + 1
    FROM chain c
    JOIN focus_sessions cur ON cur.id = c.session_id
    JOIN links l
      ON l.from_type = 'session'
     AND l.from_id = c.session_id::text
     AND l.to_type = 'session'
     AND l.link_type = 'spawned_from'
    JOIN focus_sessions parent
      ON parent.id = CASE
           WHEN l.to_id ~ '^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$'
             THEN l.to_id::uuid
         END
     AND parent.user_id = cur.user_id
    WHERE c.depth < 16
      AND synap_conversation_of_client_key(cur.metadata ->> 'clientKey') IS NULL
  ),
  -- The nearest session on each chain that names a conversation.
  bound AS (
    SELECT DISTINCT ON (c.origin)
      c.origin,
      synap_conversation_of_client_key(fs.metadata ->> 'clientKey') AS conversation
    FROM chain c
    JOIN focus_sessions fs ON fs.id = c.session_id
    WHERE synap_conversation_of_client_key(fs.metadata ->> 'clientKey') IS NOT NULL
    ORDER BY c.origin, c.depth, c.session_id
  ),
  per_conversation AS (
    SELECT s.entity_id, b.conversation, max(s.started_at) AS last_started_at
    FROM subject_sessions s
    JOIN bound b ON b.origin = s.origin
    GROUP BY s.entity_id, b.conversation
  ),
  conversations AS (
    SELECT
      p.entity_id,
      jsonb_agg(p.conversation ORDER BY p.last_started_at DESC, p.conversation) AS all_conversations
    FROM per_conversation p
    GROUP BY p.entity_id
  ),
  worked AS (
    SELECT DISTINCT s.entity_id FROM subject_sessions s
  ),
  next_props AS (
    SELECT
      t.id,
      t.properties AS old_properties,
      CASE
        WHEN w.entity_id IS NULL THEN
          coalesce(t.properties, '{}'::jsonb) - 'workedIn' - 'workedInAll'
        WHEN c.all_conversations IS NULL THEN
          (coalesce(t.properties, '{}'::jsonb) - 'workedInAll')
            || jsonb_build_object('workedIn', NULL)
        ELSE
          coalesce(t.properties, '{}'::jsonb)
            || jsonb_build_object(
                 'workedIn', c.all_conversations -> 0,
                 'workedInAll', c.all_conversations
               )
      END AS properties
    FROM targets t
    LEFT JOIN worked w ON w.entity_id = t.id
    LEFT JOIN conversations c ON c.entity_id = t.id
  )
  UPDATE entities e
  SET properties = n.properties
  FROM next_props n
  WHERE e.id = n.id
    AND n.properties IS DISTINCT FROM n.old_properties;

  PERFORM set_config('synap.worked_in_refresh', 'off', true);
END;
$$;

-- The subjects of these sessions and of every session spawned below them.
CREATE OR REPLACE FUNCTION synap_worked_in_affected(p_session_ids uuid[])
RETURNS uuid[]
LANGUAGE sql
STABLE
AS $$
  WITH RECURSIVE down AS (
    SELECT unnest(p_session_ids) AS id
    UNION
    SELECT l.from_id::uuid
    FROM down d
    JOIN links l
      ON l.to_type = 'session'
     AND l.to_id = d.id::text
     AND l.from_type = 'session'
     AND l.link_type = 'spawned_from'
    WHERE l.from_id ~ '^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$'
  )
  SELECT coalesce(array_agg(DISTINCT fs.subject_entity_id), '{}'::uuid[])
  FROM down
  JOIN focus_sessions fs ON fs.id = down.id
  WHERE fs.subject_entity_id IS NOT NULL
$$;

CREATE OR REPLACE FUNCTION synap_worked_in_on_session()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_session uuid;
  v_ids uuid[];
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_session := OLD.id;
  ELSE
    v_session := NEW.id;
  END IF;
  BEGIN
    v_ids := synap_worked_in_affected(ARRAY[v_session]);
    IF TG_OP IN ('UPDATE', 'DELETE') AND OLD.subject_entity_id IS NOT NULL THEN
      v_ids := v_ids || OLD.subject_entity_id;
    END IF;
    PERFORM synap_refresh_worked_in(v_ids);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'workedIn refresh failed for session %: %', v_session, SQLERRM;
  END;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION synap_worked_in_on_spawn_edge()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_child text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_child := OLD.from_id;
  ELSE
    v_child := NEW.from_id;
  END IF;
  IF v_child !~ '^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$' THEN
    RETURN NULL;
  END IF;
  BEGIN
    PERFORM synap_refresh_worked_in(synap_worked_in_affected(ARRAY[v_child::uuid]));
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'workedIn refresh failed for spawned session %: %', v_child, SQLERRM;
  END;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_focus_sessions_worked_in_insert ON focus_sessions;
CREATE TRIGGER trg_focus_sessions_worked_in_insert
  AFTER INSERT ON focus_sessions
  FOR EACH ROW
  WHEN (NEW.subject_entity_id IS NOT NULL)
  EXECUTE FUNCTION synap_worked_in_on_session();

DROP TRIGGER IF EXISTS trg_focus_sessions_worked_in_update ON focus_sessions;
CREATE TRIGGER trg_focus_sessions_worked_in_update
  AFTER UPDATE OF subject_entity_id, metadata ON focus_sessions
  FOR EACH ROW
  WHEN (
    OLD.subject_entity_id IS DISTINCT FROM NEW.subject_entity_id
    OR (OLD.metadata ->> 'clientKey') IS DISTINCT FROM (NEW.metadata ->> 'clientKey')
  )
  EXECUTE FUNCTION synap_worked_in_on_session();

DROP TRIGGER IF EXISTS trg_focus_sessions_worked_in_delete ON focus_sessions;
CREATE TRIGGER trg_focus_sessions_worked_in_delete
  AFTER DELETE ON focus_sessions
  FOR EACH ROW
  EXECUTE FUNCTION synap_worked_in_on_session();

DROP TRIGGER IF EXISTS trg_links_worked_in_insert ON links;
CREATE TRIGGER trg_links_worked_in_insert
  AFTER INSERT ON links
  FOR EACH ROW
  WHEN (
    NEW.link_type = 'spawned_from'
    AND NEW.from_type = 'session'
    AND NEW.to_type = 'session'
  )
  EXECUTE FUNCTION synap_worked_in_on_spawn_edge();

DROP TRIGGER IF EXISTS trg_links_worked_in_delete ON links;
CREATE TRIGGER trg_links_worked_in_delete
  AFTER DELETE ON links
  FOR EACH ROW
  WHEN (
    OLD.link_type = 'spawned_from'
    AND OLD.from_type = 'session'
    AND OLD.to_type = 'session'
  )
  EXECUTE FUNCTION synap_worked_in_on_spawn_edge();

-- The keys are the refresh's alone: any other write keeps the stored ones
-- (update) or carries none (insert).
CREATE OR REPLACE FUNCTION synap_worked_in_keep_derived()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_kept jsonb;
BEGIN
  IF current_setting('synap.worked_in_refresh', true) = 'on' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.properties := NEW.properties - 'workedIn' - 'workedInAll';
    RETURN NEW;
  END IF;
  SELECT coalesce(jsonb_object_agg(d.key, d.value), '{}'::jsonb)
  INTO v_kept
  FROM jsonb_each(coalesce(OLD.properties, '{}'::jsonb)) AS d
  WHERE d.key IN ('workedIn', 'workedInAll');
  NEW.properties :=
    (coalesce(NEW.properties, '{}'::jsonb) - 'workedIn' - 'workedInAll') || v_kept;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_entities_worked_in_keep_insert ON entities;
CREATE TRIGGER trg_entities_worked_in_keep_insert
  BEFORE INSERT ON entities
  FOR EACH ROW
  WHEN (NEW.properties ? 'workedIn' OR NEW.properties ? 'workedInAll')
  EXECUTE FUNCTION synap_worked_in_keep_derived();

DROP TRIGGER IF EXISTS trg_entities_worked_in_keep_update ON entities;
CREATE TRIGGER trg_entities_worked_in_keep_update
  BEFORE UPDATE OF properties ON entities
  FOR EACH ROW
  WHEN (
    OLD.properties ? 'workedIn' OR OLD.properties ? 'workedInAll'
    OR NEW.properties ? 'workedIn' OR NEW.properties ? 'workedInAll'
  )
  EXECUTE FUNCTION synap_worked_in_keep_derived();

-- Backfill: every work a session has taken as subject, from the truth.
SELECT synap_refresh_worked_in(
  ARRAY(
    SELECT DISTINCT subject_entity_id
    FROM focus_sessions
    WHERE subject_entity_id IS NOT NULL
  )
);
