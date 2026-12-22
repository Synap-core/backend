/**
 * A pod APP's presence ticket (0552; founder, 20 Dec 2026, the room package,
 * plan 958051ce): how an app's room hears ONE conversation live.
 *
 * The app holds its person's connection token on its own server. Its browser
 * joins the pod's `/presence` socket with a ticket its server asks for here
 * (`POST /api/hub/realtime/presence-ticket {channelId}`): the same row and
 * the same rules as every ticket (60 s, single use, one person, read only,
 * `@synap/database/realtime-room-tickets`), held by the connection's KEY (the
 * socket lives no longer than the connection) and naming ONE channel. The
 * `/presence` gate admits the socket to that channel's room only
 * (`channel:<id>`), judged again as the key, never to its person's own
 * `user:` room (`packages/realtime/src/presence-auth.ts`).
 *
 * Decided here, because only this request carries the grant: the channel is
 * one the CALLER reads (`canRead` of its `channel:` room: the person's
 * channel visibility rule, then the key's binding and grant), the same rule
 * the gate asks. A channel it cannot read is "not found", as on every
 * narrowed door.
 */
import { db, getRequestGrant } from "@synap/database";
import { mintPresenceTicket } from "@synap/database/realtime-room-tickets";
import { canRead, type Principal } from "../../access/door.js";

export type AppPresenceTicketRequest = {
  /** The person the connection acts as. */
  userId: string;
  /** The connection's key asking (its socket ends with it). */
  apiKeyId: string;
  /** The space the key is bound to; null = not bound. */
  keyWorkspaceId: string | null;
  /** The one channel whose room the socket hears. */
  channelId: string;
};

export type AppPresenceTicketResult =
  | {
      ok: true;
      ticket: string;
      expiresAt: Date;
      userId: string;
      channelId: string;
      /** The one room the socket is in: `channel:<channelId>`. */
      room: string;
    }
  | { ok: false; reason: "not_found" };

export async function issueAppPresenceTicket(
  req: AppPresenceTicketRequest
): Promise<AppPresenceTicketResult> {
  const room = `channel:${req.channelId}`;
  const principal: Principal = {
    userId: req.userId,
    grant: getRequestGrant() ?? null,
    key: { userId: req.userId, workspaceId: req.keyWorkspaceId },
  };
  if (!(await canRead(principal, { room }))) {
    return { ok: false, reason: "not_found" };
  }
  const { ticket, expiresAt } = await mintPresenceTicket(db, {
    userId: req.userId,
    apiKeyId: req.apiKeyId,
    channelId: req.channelId,
  });
  return {
    ok: true,
    ticket,
    expiresAt,
    userId: req.userId,
    channelId: req.channelId,
    room,
  };
}
