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
-- Guarded: the swap needs no two agents in one place. A pod where two agents
-- differ ONLY by their role (its role-only duplicates) cannot take the new
-- index; the migration then REFUSES with an error that names each group and
-- its agents, and changes nothing (the runner rolls the file back). Merge or
-- remove one agent of each group, then update again. The founder's pod had
-- none on 15 Dec 2026 (one agent with a role, alone in its place).
--
-- Idempotent: once swapped, a second run finds the new index and the old one
-- gone, and only re-checks that the place is still unique (it is: the index
-- holds it). The role column stays: it is the agent's default role.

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
    RAISE EXCEPTION
      '0530: % place(s) (person, program, computer, OS user) hold several agents that differ only by their role. Keep one agent per place (merge or remove the others), then update again. %',
      places, dupes
      USING ERRCODE = 'unique_violation';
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
