-- 0530: one agent per program per computer (orchestration round, 15 Dec 2026,
-- lane L5; lane map proposal 89b16f96 section 1).
--
-- A role is something an agent WEARS (its default, `users.agent_role`, plus
-- what it can also be, `agent_personalities`), never part of who it is. 0395
-- put the role in the agent identity index, so "CRM worker · Claude Code on
-- devbox" was a second agent beside the plain Claude Code on the same
-- computer and OS user. From here the identity is (person, program,
-- computer, OS user): the same index without `agent_role`.
--
-- Guarded, and it NEVER fails the update: the swap needs no two agents in
-- one place. A pod where two agents differ ONLY by their role (its role-only
-- duplicates) cannot take the new index yet; the migration then raises a
-- NOTICE naming each group and its agents, KEEPS 0395's index and creates
-- nothing. A RAISE EXCEPTION here would stop the update engine on that pod
-- for good (the runner retries the same file on every update, and a compose
-- pod's api waits on the migrations before it starts). The code works with
-- the old index: every finder takes the oldest agent of a place, and wearing
-- a role is compare-and-set. The person is shown each group as a roster
-- cleanup item (`retire_agent`, why `same_place`), and the swap is retried
-- at every boot (`ensureAgentPlaceIndex`, @synap/database, the same check and
-- the same index) and when an agent is removed, once no group remains.
-- The founder's pod had none on 15 Dec 2026 (one agent with a role, alone in
-- its place).
--
-- Idempotent: once swapped, a second run finds no group (the index holds the
-- place) and IF [NOT] EXISTS makes both statements no-ops. The role column
-- stays: it is the agent's default role.

DO $$
DECLARE
  places int;
  dupes text;
BEGIN
  SELECT count(*),
         string_agg(
           format(
             'person %s, program %s, computer %s, OS user %s: agents %s',
             person, program, computer, seat, ids
           ),
           '; '
         )
    INTO places, dupes
    FROM (
      SELECT created_by_user_id AS person,
             agent_type AS program,
             COALESCE(NULLIF(host_user_id, ''), 'none') AS computer,
             COALESCE(NULLIF(host_seat, ''), 'none') AS seat,
             string_agg(
               id || COALESCE(' (role ' || agent_role || ')', ' (no role)'),
               ', ' ORDER BY created_at, id
             ) AS ids
        FROM users
       WHERE user_type = 'agent'
         AND agent_template IS NULL
         AND COALESCE(is_personal_agent, false) = false
         AND created_by_user_id IS NOT NULL
         AND agent_type IS NOT NULL
         AND agent_type <> 'machine'
       GROUP BY created_by_user_id,
                agent_type,
                COALESCE(host_user_id, ''),
                COALESCE(host_seat, ''),
                COALESCE(NULLIF(host_user_id, ''), 'none'),
                COALESCE(NULLIF(host_seat, ''), 'none')
      HAVING count(*) > 1
    ) groups;

  IF places > 0 THEN
    -- Kept as it was: the pod reports these places to its person and swaps
    -- the index once none remains (`ensureAgentPlaceIndex`).
    RAISE NOTICE
      '0530: % place(s) (person, program, computer, OS user) hold several agents that differ only by their role; the identity index stays as 0395 made it until one agent per place is kept. %',
      places, dupes;
    RETURN;
  END IF;

  DROP INDEX IF EXISTS idx_users_service_agent_identity_unique;

  CREATE UNIQUE INDEX IF NOT EXISTS idx_users_service_agent_place_unique
    ON users (
      created_by_user_id,
      agent_type,
      COALESCE(host_user_id, ''),
      COALESCE(host_seat, '')
    )
    WHERE user_type = 'agent'
      AND agent_template IS NULL
      AND COALESCE(is_personal_agent, false) = false
      AND created_by_user_id IS NOT NULL
      AND agent_type IS NOT NULL
      AND agent_type <> 'machine';
END $$;
