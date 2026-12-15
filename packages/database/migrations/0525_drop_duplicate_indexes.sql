-- 0525: drop the nine second copies of an index (finding bf230412).
--
-- Each pair below indexes the SAME columns twice: the copy dropped here, and
-- the copy kept (a UNIQUE constraint or unique index, or the older/declared
-- index). The second copy serves no read the first cannot and costs a write on
-- every insert and update of the table. Measured on the founder's pod,
-- 14 Dec 2026, read-only (pg_stat_user_indexes, counters since the
-- 17:15 UTC restart): the dropped copies carry idx_scan 0 except
--   agents_intelligence_service_id_agent_slug_unique  66  (kept twin: 0)
--   compacted_states_channel_version_idx              64  (kept twin: 0)
--   (agents_intelligence_service_id_idx 0, its kept twin ..._service_idx 6)
-- Those scans are the planner's pick between two identical indexes; the
-- kept twin answers the same probes. Sizes: 8-16 kB per copy, 112 kB for
-- chat_turn_events_turn_seq_idx.
--
-- A copy is dropped ONLY while its kept twin exists, so a pod that lacks the
-- twin keeps the copy (a fresh pod's agents table has fewer of the 0009-0012
-- indexes than an old one). Plain DROP INDEX: the runner wraps a migration in
-- a transaction and these tables are small. All nine are plain indexes, not
-- constraints (the kept side is the constraint where there is one).
--
-- Schema side: the drizzle declarations of the dropped copies are removed, and
-- two declarations are renamed to the names every pod has
-- (idx_proposals_session_id, agents_service_slug_unique). The baseline
-- loses the same CREATE INDEX lines (its agents_active_idx becomes
-- idx_agents_active, the declared name).

DO $$
DECLARE
  pair text[];
  pairs text[][] := ARRAY[
    -- {copy to drop, twin to keep}
    ARRAY['agents_active_idx', 'idx_agents_active'],
    ARRAY['agents_intelligence_service_id_agent_slug_unique', 'agents_service_slug_unique'],
    ARRAY['agents_intelligence_service_id_idx', 'agents_intelligence_service_idx'],
    ARRAY['chat_turn_events_turn_seq_idx', 'chat_turn_events_turn_seq_unique'],
    ARRAY['channel_connections_channel_user_idx', 'channel_connections_channel_user_unique'],
    ARRAY['compacted_states_channel_version_idx', 'compacted_states_channel_version_unique'],
    ARRAY['channel_link_tokens_token_idx', 'channel_link_tokens_token_key'],
    ARRAY['idx_admin_invitations_token_hash', 'admin_invitations_token_hash_key'],
    ARRAY['idx_provisioning_tokens_token_hash', 'provisioning_tokens_token_hash_key']
  ];
BEGIN
  FOREACH pair SLICE 1 IN ARRAY pairs LOOP
    IF EXISTS (
      SELECT 1 FROM pg_indexes
       WHERE schemaname = current_schema() AND indexname = pair[2]
    ) THEN
      EXECUTE format('DROP INDEX IF EXISTS %I.%I', current_schema(), pair[1]);
    END IF;
  END LOOP;
END $$;
