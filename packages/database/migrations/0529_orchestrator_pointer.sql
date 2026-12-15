-- 0529 — The designated orchestrator (founder decisions, 15 Dec 2026,
-- orchestration plan 50e1ee8e §2): any agent a person owns can be their
-- orchestrator, Synap AI by default, switchable, one at a time.
--
-- 1. `user_preferences.orchestrator_agent_id`: the agent that orchestrates
--    this person's work. NULL = Synap AI (the person's personal agent,
--    `users.is_personal_agent`). One row per person, so one orchestrator at a
--    time. Written only by the person-only door (`agentUsers.setOrchestrator`,
--    `PUT /api/hub/agents/orchestrator`), which checks the agent is the
--    person's own and not paused; an agent key is refused. Read by the roster
--    (`orchestrator: true` on the designated row) and the intelligence
--    service. No foreign key, on purpose: a removed agent leaves a dangling
--    id, which every reader takes as "no agent named" (Synap AI), and the
--    preferences row is never deleted with an agent.
--
-- 2. The `orchestrator` ROLE (OFFICIAL_AGENT_DUTIES): a pod-wide system
--    personality, as 0506 seeded the other official duties. A role is
--    guidance, never a grant: nothing here is read by a permission check.
--    A pod that already holds a pod-wide `orchestrator` keeps its own row.
--
-- NO INDEX: read by primary key only. Fresh installs also get the column from
-- 0000_baseline_schema.sql. Re-runnable: IF NOT EXISTS, ON CONFLICT DO NOTHING.

ALTER TABLE "user_preferences"
  ADD COLUMN IF NOT EXISTS "orchestrator_agent_id" text;

INSERT INTO "personalities"
  ("slug", "name", "description", "instructions", "skills", "write_mode",
   "worker", "scope", "origin", "metadata")
VALUES
  ('orchestrator', 'Orchestrator',
   'Plans the work, hands each piece to an agent with a role, and brings the results to you.',
   'You orchestrate this person''s work. Plan first: split the goal into sessions, each with its criteria. Hand each piece to the agent that fits, naming the role it takes. Follow each session''s room, answer what you can, and bring every result to the person for review. Never do a piece yourself when an agent was handed it.',
   ARRAY['system/synap/hand-off','system/synap/focus-sessions'],
   'ask-first', false, 'pod', 'system', '{"fromDuty":"official"}')
ON CONFLICT ("slug") WHERE "scope" = 'pod' DO NOTHING;
