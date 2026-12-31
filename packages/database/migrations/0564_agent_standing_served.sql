-- 0564 — when the pod last SERVED its standing rules to an agent that connects
-- (K2 W1, founder decision k2-outside-agents, 22 Dec 2026: "Deliver rules to
-- connected agents now").
--
-- One row per (agent, channel), upserted each time the words are sent:
--   agent_user_id  the agent served (`users.id`, an agent that connects; the
--                  agents the pod runs get the rules every turn and are never
--                  stamped).
--   channel        how they went out: 'session-start' (the start_session
--                  reply), 'orient' (the orient reply), 'on-request' (the
--                  `synap_standing` tool).
--   version        the standing read's version (`readStandingForAgent`): the
--                  words that agent was sent.
--   served_at      when.
--
-- A record that the pod SENT the words, never that a model followed them. A
-- reply that skipped them (`standingVersion` unchanged, or no room left in the
-- reply) writes nothing. Read by Know-how (W2: "Last sent 2 h ago", "Not sent
-- since your edit").
--
-- Fresh installs get the table from 0000_baseline_schema.sql; the foreign key
-- is added here, so it holds on both.

CREATE TABLE IF NOT EXISTS "agent_standing_served" (
  "agent_user_id" text NOT NULL,
  "channel"       text NOT NULL,
  "version"       text NOT NULL,
  "served_at"     timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("agent_user_id", "channel")
);

DO $$ BEGIN
  ALTER TABLE "agent_standing_served" ADD CONSTRAINT "agent_standing_served_channel_check"
    CHECK ("channel" IN ('session-start', 'orient', 'on-request'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "agent_standing_served" ADD CONSTRAINT "agent_standing_served_agent_user_id_users_id_fk"
    FOREIGN KEY ("agent_user_id") REFERENCES "users"("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
