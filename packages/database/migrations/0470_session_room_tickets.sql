-- 0470 — session room tickets: pod admin opens one document's live room
-- (design 03ceae14 §2, founder default Q1 of 30 Nov 2026: "pod admin joins a
-- document's live room with a short-lived session room ticket").
--
-- Pod admin calls the pod with the Kratos session COOKIE: its page script
-- holds no session token, and the `/yjs` handshake reads only `auth.token`.
-- It now asks the existing ticket door (0438) for a ticket through its own
-- session (tRPC `realtime.roomTicket`), on behalf of ONE renderer-bundle cell
-- that declares the `document.room` write. Same ticket, same gate, same
-- rules: 60 s, single use, one person, one document, read or edit decided
-- when it is made and lowered again by the document's floor when claimed.
--
-- A ticket is now held EITHER by a pod app's connection key (`api_key_id`,
-- the socket ends with that connection: the 0438 sweep) OR by a signed-in
-- session for a cell: `for_cell` (the cell type key the ticket was asked
-- for), `kratos_session_id` (the Kratos session that asked: its socket is
-- bound to it) and `session_expires_at` (when that session ends). The realtime
-- ticket sweep drops a session's socket once its session has expired or its
-- person no longer holds access to the pod, as it drops a key's socket when
-- its connection ends. Exactly one holder, never both, never neither.

ALTER TABLE "realtime_room_tickets" ALTER COLUMN "api_key_id" DROP NOT NULL;

ALTER TABLE "realtime_room_tickets" ADD COLUMN IF NOT EXISTS "for_cell" text;
ALTER TABLE "realtime_room_tickets" ADD COLUMN IF NOT EXISTS "kratos_session_id" text;
ALTER TABLE "realtime_room_tickets" ADD COLUMN IF NOT EXISTS "session_expires_at" timestamptz;

DO $$ BEGIN
  ALTER TABLE "realtime_room_tickets" ADD CONSTRAINT "realtime_room_tickets_holder_check"
    CHECK (
      ("api_key_id" IS NOT NULL AND "for_cell" IS NULL AND "kratos_session_id" IS NULL)
      OR ("api_key_id" IS NULL AND "for_cell" IS NOT NULL AND "kratos_session_id" IS NOT NULL)
    );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
