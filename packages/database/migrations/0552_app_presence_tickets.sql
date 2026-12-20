-- 0552 — a pod app's presence ticket for ONE channel (founder, 20 Dec 2026,
-- the room package, plan 958051ce): an app's room hears its conversation
-- live.
--
-- A pod app holds its person's connection token on its own server, never in
-- the browser. To hear a room's live events (`chat:message`, a teammate
-- answering, a request decided) its browser joins the pod's `/presence`
-- socket with a PRESENCE ticket its server asked for through the Hub
-- (`POST /api/hub/realtime/presence-ticket {channelId}`). The same row, store
-- and rules as every ticket (0438, 0470, 0488): 60 s, single use, one person,
-- read only. What differs from pod admin's session presence ticket (0488):
--   - its holder is the connection's KEY (`api_key_id`, as a room ticket's,
--     0438), never a Kratos session: the socket lives no longer than the
--     connection (the realtime ticket sweep);
--   - it names ONE channel (`channel_id`): the `/presence` gate admits the
--     socket to that channel's room only (`channel:<id>`, when the person and
--     the key's grant read it), and NOT to its person's own `user:<id>` room,
--     which hears every conversation and every needs-you change of the person.
--
-- `channel_id` is set exactly on a key's presence ticket. A session's
-- presence ticket (0488) and every room ticket keep it NULL.

ALTER TABLE "realtime_room_tickets" ADD COLUMN IF NOT EXISTS "channel_id" uuid;

ALTER TABLE "realtime_room_tickets"
  DROP CONSTRAINT IF EXISTS "realtime_room_tickets_kind_check",
  ADD CONSTRAINT "realtime_room_tickets_kind_check"
    CHECK (
      ("kind" = 'room' AND "document_id" IS NOT NULL AND "channel_id" IS NULL)
      OR ("kind" = 'presence' AND "document_id" IS NULL AND "for_cell" IS NULL
          AND "access" = 'read'
          AND (
            ("api_key_id" IS NULL AND "kratos_session_id" IS NOT NULL
             AND "channel_id" IS NULL)
            OR ("api_key_id" IS NOT NULL AND "kratos_session_id" IS NULL
                AND "channel_id" IS NOT NULL)
          ))
    );
