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
 *    bundle cell declaring `document.room` (`cellMayOpenRoom`).
 * A document the person cannot read is NOT_FOUND. 60 tickets a minute per
 * person (a reconnecting editor asks one per attempt). The mutation's input
 * is logged by the audit middleware; the issue by the line below, as the Hub
 * door logs its own.
 */
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { createLogger } from "@synap-core/core";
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
      // The socket is bound to this Kratos session: one with no id cannot
      // be bound, and is refused like any other non-session caller.
      const kratosSessionId = (
        ctx.session as { id?: unknown } | null | undefined
      )?.id;
      if (
        ctx.isHubProtocol ||
        ctx.keyType ||
        !ctx.session ||
        ctx.session.device ||
        ctx.sessionKind !== "kratos" ||
        typeof kratosSessionId !== "string" ||
        kratosSessionId.length === 0
      ) {
        refuse(
          "ROOM_TICKET_NOT_A_SESSION",
          "This ticket is for a signed-in browser session. An app's connection uses the Hub room-ticket door; the Synap app opens the room with its own token."
        );
      }
      const sessionExpiry = ctx.session.expires_at
        ? new Date(ctx.session.expires_at)
        : null;
      const out = await issueSessionRoomTicket({
        userId: requireUserId(ctx.userId),
        session: {
          id: kratosSessionId,
          expiresAt:
            sessionExpiry && !Number.isNaN(sessionExpiry.getTime())
              ? sessionExpiry
              : null,
        },
        documentId: input.documentId,
        forCell: input.forCell,
        access: input.access,
      });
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
});
