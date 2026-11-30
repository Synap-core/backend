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
 */
import { pgTable, text, timestamp, uuid, index } from "drizzle-orm/pg-core";

/** What a ticket lets its socket do (0438 `realtime_room_tickets_access_check`). */
export const ROOM_TICKET_ACCESS = ["read", "edit"] as const;
export type RoomTicketAccess = (typeof ROOM_TICKET_ACCESS)[number];

export const realtimeRoomTickets = pgTable(
  "realtime_room_tickets",
  {
    /** sha256(raw ticket), hex — the only form of the ticket that is stored. */
    ticketHash: text("ticket_hash").primaryKey(),
    /** The person the connection acts as. */
    userId: text("user_id").notNull(),
    /** The ONE document whose room the ticket opens. */
    documentId: uuid("document_id").notNull(),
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
