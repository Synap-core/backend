/**
 * Realtime room tickets (0438): how a pod APP opens a live Yjs room.
 *
 * A pod app holds its person's connection token (an `app_person` api key) on
 * its own server, never in the browser. To open a document's live room from
 * the browser it trades that token for a ticket (`POST
 * /api/hub/realtime/room-ticket`): short-lived (60 s), single use, bound to
 * the person, the document and the access the connection's grant allows
 * (`read` or `edit`). The `/yjs` gate claims it once
 * (`@synap/database/realtime-room-tickets`), and the socket then lives no
 * longer than the connection (`apiKeyId`, re-checked by the ticket sweep).
 *
 * Only a sha256 of the ticket is stored (the `mcp_connect_codes` rule): the
 * raw ticket is answered once and never persisted.
 *
 * 0470: pod admin, signed in with the Kratos cookie and holding no token in
 * its page, asks for the same ticket through its session for ONE cell that
 * declares the `document.room` write (`forCell` + `kratosSessionId`, no
 * `apiKeyId`); the socket then lives no longer than that session and its
 * person's access to the pod.
 *
 * 0488: the same session asks for a PRESENCE ticket (`kind: "presence"`,
 * tRPC `realtime.presenceTicket`, decision 9e1e17fb): no document, no cell,
 * read only; the `/presence` gate admits it to the person's OWN `user:<id>`
 * room and nothing else, so pod admin hears its needs-you count change.
 *
 * 0552: a pod APP's presence ticket (`POST /api/hub/realtime/presence-ticket`,
 * the room package): held by the connection's key (`apiKeyId`, no Kratos
 * session) and naming ONE channel (`channelId`); the `/presence` gate admits
 * it to that channel's room only, never its person's own `user:<id>` room.
 */
import { pgTable, text, timestamp, uuid, index } from "drizzle-orm/pg-core";

/** What a ticket lets its socket do (0438 `realtime_room_tickets_access_check`). */
export const ROOM_TICKET_ACCESS = ["read", "edit"] as const;
export type RoomTicketAccess = (typeof ROOM_TICKET_ACCESS)[number];

/**
 * What a ticket opens (0488 `realtime_room_tickets_kind_check`): `room`, one
 * document's `/yjs` room; `presence`, its person's own `/presence` room.
 */
export const ROOM_TICKET_KINDS = ["room", "presence"] as const;
export type RoomTicketKind = (typeof ROOM_TICKET_KINDS)[number];

export const realtimeRoomTickets = pgTable(
  "realtime_room_tickets",
  {
    /** sha256(raw ticket), hex — the only form of the ticket that is stored. */
    ticketHash: text("ticket_hash").primaryKey(),
    /** The person the connection acts as. */
    userId: text("user_id").notNull(),
    /** `room` (0438/0470) or `presence` (0488). */
    kind: text("kind").$type<RoomTicketKind>().notNull().default("room"),
    /** The ONE document whose room the ticket opens; NULL for a presence ticket. */
    documentId: uuid("document_id"),
    /** `read` or `edit`: the most the socket may do in that room. */
    access: text("access").$type<RoomTicketAccess>().notNull(),
    /**
     * The connection's key that asked for it: the socket ends with it. NULL
     * for a session ticket (0470), which carries `forCell` instead: exactly
     * one of the two is set (`realtime_room_tickets_holder_check`).
     */
    apiKeyId: uuid("api_key_id"),
    /**
     * 0470: a ticket a signed-in SESSION asked for (pod admin, tRPC
     * `realtime.roomTicket`): the cell type key of the frame it relays the
     * room to, a cell that declares the `document.room` write. NULL for a pod
     * app's key ticket.
     */
    forCell: text("for_cell"),
    /**
     * 0470: the Kratos session that asked for a session ticket. Its socket is
     * bound to it: the realtime ticket sweep drops the socket once the
     * session has expired (`sessionExpiresAt`) or its person no longer holds
     * access to the pod. Set exactly when `forCell` is.
     */
    kratosSessionId: text("kratos_session_id"),
    /** 0470: when that Kratos session expires (NULL: Kratos said nothing). */
    sessionExpiresAt: timestamp("session_expires_at", {
      mode: "date",
      withTimezone: true,
    }),
    /**
     * 0552: the ONE channel a pod app's presence ticket opens (its room,
     * `channel:<id>`). Set exactly on a presence ticket held by a key; NULL
     * on a session's presence ticket and on every room ticket.
     */
    channelId: uuid("channel_id"),
    expiresAt: timestamp("expires_at", {
      mode: "date",
      withTimezone: true,
    }).notNull(),
    /** Single-use marker. NULL = unclaimed; set atomically by the `/yjs` gate. */
    consumedAt: timestamp("consumed_at", { mode: "date", withTimezone: true }),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    expiresIdx: index("realtime_room_tickets_expires_idx").on(table.expiresAt),
  })
);

export type RealtimeRoomTicket = typeof realtimeRoomTickets.$inferSelect;
