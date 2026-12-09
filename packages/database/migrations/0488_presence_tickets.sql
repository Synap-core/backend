-- 0488 — presence tickets: pod admin hears its own needs-you changes live
-- (decision 9e1e17fb, founder "ok" 7 Dec 2026: the needs-you badge count
-- `signals.count` is refreshed through realtime when what it counts changes,
-- with a 5-minute poll as the fallback).
--
-- Pod admin is signed in with the Kratos session COOKIE: its page holds no
-- token for the `/presence` handshake, which reads only `auth.token`. It now
-- asks for a PRESENCE ticket through its session (tRPC
-- `realtime.presenceTicket`): the same row, the same store and the same rules
-- as a session room ticket (0470): 60 s, single use, one person, bound to the
-- Kratos session that asked (the realtime ticket sweep drops the socket once
-- that session expires or its person loses the pod). What it opens differs:
-- not a document's `/yjs` room but the person's OWN `user:<id>` room on
-- `/presence`, and nothing else (no workspace or view room, no `join-room`).
--
-- `kind` says which: `room` (every row so far; a document's room, 0438/0470)
-- or `presence` (no document, no key, no cell; a Kratos session). A presence
-- ticket is `read`: its socket only listens.

ALTER TABLE "realtime_room_tickets" ADD COLUMN IF NOT EXISTS "kind" text NOT NULL DEFAULT 'room';
ALTER TABLE "realtime_room_tickets" ALTER COLUMN "document_id" DROP NOT NULL;

DO $$ BEGIN
  ALTER TABLE "realtime_room_tickets" ADD CONSTRAINT "realtime_room_tickets_kind_check"
    CHECK (
      ("kind" = 'room' AND "document_id" IS NOT NULL)
      OR ("kind" = 'presence' AND "document_id" IS NULL AND "api_key_id" IS NULL
          AND "for_cell" IS NULL AND "kratos_session_id" IS NOT NULL
          AND "access" = 'read')
    );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- The holder check (0470) required a cell on every session ticket; a presence
-- ticket is a session's with no cell. Still exactly one holder: a key, or a
-- Kratos session (with its cell when it opens a room).
ALTER TABLE "realtime_room_tickets"
  DROP CONSTRAINT IF EXISTS "realtime_room_tickets_holder_check",
  ADD CONSTRAINT "realtime_room_tickets_holder_check"
    CHECK (
      ("api_key_id" IS NOT NULL AND "for_cell" IS NULL AND "kratos_session_id" IS NULL)
      OR ("api_key_id" IS NULL AND "kratos_session_id" IS NOT NULL
          AND ("for_cell" IS NOT NULL OR "kind" = 'presence'))
    );
