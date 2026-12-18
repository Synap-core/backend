/**
 * `realtime.roomTicket` — a signed-in SESSION's room ticket (0470, design
 * 03ceae14 §2, founder default Q1 of 30 Nov 2026).
 *
 * Pod admin is signed in with the Kratos session COOKIE: its page script
 * holds no token, and the `/yjs` handshake reads only `auth.token`. To relay
 * ONE document's live room to the frame of a cell (the renderer bundle's
 * document editor), its host asks here for the same ticket a pod app gets
 * from Hub `POST /realtime/room-ticket` (one person, one document, 60 s, one
 * use; `services/realtime/room-ticket.ts`), naming the cell (`forCell`). It
 * then connects to `/yjs|<room>` with `{ userId, token: ticket }`; every
 * reconnect asks for a new ticket. The ticket records this Kratos session:
 * the realtime sweep drops the socket once the session expires or the person
 * loses access to the pod (a sign-out before expiry is not seen: the realtime
 * server holds no Kratos admin access).
 *
 * Refused (FORBIDDEN, `cause.reasonCode`):
 *  - `ROOM_TICKET_AGENT`: an acting agent (its writes are proposals; a room
 *    writes directly);
 *  - `ROOM_TICKET_NOT_A_SESSION`: anything but a person's Kratos session with
 *    an id (an API key: the Hub door; a Synap app's device token: it opens
 *    the room with its own token);
 *  - `ROOM_TICKET_CELL_UNDECLARED`: `forCell` is not a `synap` renderer
 *    bundle cell declaring `document.room` (`cellMayOpenRoom`);
 *  - `ROOM_TICKET_LOCAL_CELL_NOT_ADMIN`: `forCell` is a local pack's cell
 *    (`local:<slug>:<key>`) and the person is not a pod admin: only an
 *    admin's own session opens a room for code from their computer.
 * A document the person cannot read is NOT_FOUND. 60 tickets a minute per
 * person (a reconnecting editor asks one per attempt). The mutation's input
 * is logged by the audit middleware; the issue by the line below, as the Hub
 * door logs its own.
 *
 * `realtime.presenceTicket` (0488, decision 9e1e17fb) — the same session's
 * ticket to its person's OWN `/presence` room (`user:<id>`), so pod admin's
 * needs-you badge and pages refresh when what they count changes
 * (`notification:new`, `focus_session:updated`, a pod-wide
 * `proposal:reviewed`) instead of polling every minute. No input: it names no
 * room, the `/presence` gate admits it to its person's own room and, on
 * `join-room`, to a channel's room the person may read (pod admin relays the
 * room its page shows into the room cell's frame, frame contract 46), and
 * refuses every other (`packages/realtime/src/presence-auth.ts`). Same ticket rules:
 * 60 s, one use, bound to this Kratos session (the ticket sweep drops the
 * socket when it expires or the person loses the pod); its own budget of 60
 * a minute (one per connect or reconnect). Refused like the room ticket:
 * `PRESENCE_TICKET_AGENT`, `PRESENCE_TICKET_NOT_A_SESSION`.
 */
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { createLogger } from "@synap-core/core";
import { db } from "@synap/database";
import { mintPresenceTicket } from "@synap/database/realtime-room-tickets";
import { router, protectedProcedure } from "../trpc.js";
import { requireUserId } from "../utils/user-scoped.js";
import {
  userRateLimitMiddleware,
  type UserRateLimit,
} from "../middleware/ai-rate-limit.js";
import { issueSessionRoomTicket } from "../services/realtime/room-ticket.js";

const logger = createLogger({ module: "realtime-room-ticket" });

/** The session ticket door's budget, per person. */
export const SESSION_ROOM_TICKET_LIMIT: UserRateLimit = {
  name: "room-ticket",
  max: 60,
  windowMs: 60_000,
};

/** The presence ticket door's budget, per person (its own window). */
export const PRESENCE_TICKET_LIMIT: UserRateLimit = {
  name: "presence-ticket",
  max: 60,
  windowMs: 60_000,
};

export const roomTicketInput = z.object({
  documentId: z.string().uuid(),
  /** The cell type key of the frame the host relays the room to. */
  forCell: z.string().min(1).max(200),
  /** Ask for a read-only ticket even when editing is allowed. */
  access: z.enum(["read", "edit"]).optional(),
});

function refuse(reasonCode: string, message: string): never {
  throw new TRPCError({
    code: "FORBIDDEN",
    message,
    cause: { reasonCode },
  });
}

/**
 * The Kratos session asking for a ticket: its id (the socket is bound to it)
 * and its expiry. Anything but a person's own browser session (a key, a Hub
 * caller, a Synap app's device session, a session with no id) is refused with
 * `<prefix>_NOT_A_SESSION`.
 */
function browserSessionOf(
  ctx: {
    isHubProtocol?: unknown;
    keyType?: unknown;
    sessionKind?: unknown;
    session?: unknown;
  },
  prefix: "ROOM_TICKET" | "PRESENCE_TICKET"
): { id: string; expiresAt: Date | null } {
  const session = ctx.session as
    { id?: unknown; device?: unknown; expires_at?: unknown } | null | undefined;
  // The socket is bound to this Kratos session: one with no id cannot
  // be bound, and is refused like any other non-session caller.
  const kratosSessionId = session?.id;
  if (
    ctx.isHubProtocol ||
    ctx.keyType ||
    !session ||
    session.device ||
    ctx.sessionKind !== "kratos" ||
    typeof kratosSessionId !== "string" ||
    kratosSessionId.length === 0
  ) {
    refuse(
      `${prefix}_NOT_A_SESSION`,
      "This ticket is for a signed-in browser session. An app's connection uses the Hub room-ticket door; the Synap app opens the room with its own token."
    );
  }
  const sessionExpiry =
    typeof session.expires_at === "string" || session.expires_at instanceof Date
      ? new Date(session.expires_at)
      : null;
  return {
    id: kratosSessionId,
    expiresAt:
      sessionExpiry && !Number.isNaN(sessionExpiry.getTime())
        ? sessionExpiry
        : null,
  };
}

export const realtimeRouter = router({
  roomTicket: protectedProcedure
    .use(userRateLimitMiddleware(SESSION_ROOM_TICKET_LIMIT))
    .input(roomTicketInput)
    .mutation(async ({ ctx, input }) => {
      if (ctx.agentUserId) {
        refuse(
          "ROOM_TICKET_AGENT",
          "An agent cannot open a live room: its changes go through proposals."
        );
      }
      const session = browserSessionOf(ctx, "ROOM_TICKET");
      const out = await issueSessionRoomTicket({
        userId: requireUserId(ctx.userId),
        session,
        documentId: input.documentId,
        forCell: input.forCell,
        access: input.access,
      });
      if (!out.ok && out.reason === "local_cell_not_admin") {
        refuse(
          "ROOM_TICKET_LOCAL_CELL_NOT_ADMIN",
          "Only a pod admin can let a local renderer edit a live document."
        );
      }
      if (!out.ok && out.reason === "cell_undeclared") {
        refuse(
          "ROOM_TICKET_CELL_UNDECLARED",
          "This cell cannot open a live room: only a Synap renderer cell that declares document.room can."
        );
      }
      if (!out.ok) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Document not found",
        });
      }
      logger.info(
        {
          documentId: out.documentId,
          access: out.access,
          forCell: input.forCell,
          userId: out.userId,
        },
        "realtime room ticket issued (session)"
      );
      return {
        ticket: out.ticket,
        expiresAt: out.expiresAt.toISOString(),
        userId: out.userId,
        documentId: out.documentId,
        room: out.room,
        access: out.access,
      };
    }),

  presenceTicket: protectedProcedure
    .use(userRateLimitMiddleware(PRESENCE_TICKET_LIMIT))
    .mutation(async ({ ctx }) => {
      if (ctx.agentUserId) {
        refuse(
          "PRESENCE_TICKET_AGENT",
          "An agent does not hold a browser's live connection: it reads the pod through its own doors."
        );
      }
      const session = browserSessionOf(ctx, "PRESENCE_TICKET");
      const userId = requireUserId(ctx.userId);
      const out = await mintPresenceTicket(db, { userId, session });
      logger.info({ userId }, "realtime presence ticket issued (session)");
      return {
        ticket: out.ticket,
        expiresAt: out.expiresAt.toISOString(),
        userId,
      };
    }),
});
