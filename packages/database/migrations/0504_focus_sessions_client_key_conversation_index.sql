-- 0504: which sessions did this agent conversation start? One index probe.
--
-- The conversation change feed (`listConversationSessions`,
-- api services/focus-sessions/conversation-changes.ts) is what synap-bridge's
-- long-poll reads for every Claude Code conversation: on every wake and every
-- fallback poll it lists the sessions the conversation STARTED (its client
-- key names it, `metadata.clientKey` = `key:<uuid>|conv:<conversation>`) or
-- holds a live runner on. The first half was `right(metadata->>'clientKey', n)
-- = '|conv:<conversation>'`, which no index serves: each read walked every
-- session of the person through `idx_focus_sessions_user_id` and filtered
-- them all (founder's pod, 10 Dec 2026, MEASURED: 54,624 rows removed by
-- filter, 6,783 buffers, 80 ms + 35 ms planning; 443k calls since 7 Dec,
-- 10.6% of all database time).
--
-- This index holds the conversation each key names: everything after the
-- FIRST `|conv:` (the same split `parseRunnerClientKey` makes), NULL when the
-- key names none. The expression below is `clientKeyConversationSql`
-- (database schema/focus-sessions.ts), which the read renders too: Postgres
-- uses an expression index only when the query carries the same expression.
-- Change both together (`conversation-sessions-index.pglite.test.ts` pins it).
--
-- Plain CREATE INDEX (the runner wraps each migration in a transaction);
-- about 57,000 rows on the largest pod. Idempotent.

CREATE INDEX IF NOT EXISTS "idx_focus_sessions_client_key_conversation"
  ON "focus_sessions" ((substr(metadata ->> 'clientKey', nullif(strpos(metadata ->> 'clientKey', '|conv:'), 0) + 6)));
