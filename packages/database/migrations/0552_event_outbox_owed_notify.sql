-- 0552: an owed fact is DELIVERED right after its transaction commits.
--
-- Pollers-vs-push plan b14ac588, step 5 (decision D2). A fact owed inside
-- another statement (`transitionProposal`'s review fact, ~161 call sites)
-- had no caller to dispatch it after commit, so it waited for the sweeper
-- (a 30 s grace plus a 1-minute clock: about 2 minutes seen live). An
-- AFTER INSERT statement trigger on `event_outbox` NOTIFYs `event_outbox_owed`
-- so every owe, whichever writer made it, wakes the ONE dispatcher
-- (`packages/api/src/utils/outbox-owed-listener.ts`).
--
-- Delivery semantics (Postgres): NOTIFY is sent at COMMIT (a rolled-back owe
-- notifies nobody), and identical (channel, payload) pairs inside one
-- transaction fold into one, so the payload is EMPTY: one wake per
-- transaction, however many rows it owed. The dispatcher reads the rows
-- itself (never trusts a payload), so nothing of a fact is ever broadcast to
-- the database's other LISTENers. A NOTIFY lost while no listener is
-- connected is recovered by the listener's reconnect drain and by the
-- sweeper, which stays the safety net.
-- Additive and idempotent: CREATE OR REPLACE FUNCTION + DROP TRIGGER IF EXISTS.

CREATE OR REPLACE FUNCTION synap_notify_event_outbox_owed()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM pg_notify('event_outbox_owed', '');
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS event_outbox_owed_notify ON "event_outbox";
CREATE TRIGGER event_outbox_owed_notify
  AFTER INSERT ON "event_outbox"
  FOR EACH STATEMENT
  EXECUTE FUNCTION synap_notify_event_outbox_owed();
