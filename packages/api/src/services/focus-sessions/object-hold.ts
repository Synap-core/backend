/**
 * WHO HOLDS AN OBJECT'S CONVERSATION. A session "takes charge" of an object (a
 * record, a document, a goal) by being named on the object's room
 * (`channels.metadata.holder = { sessionId, since }`): one column value, so one
 * holder at most. The session keeps its OWN room (`focus_sessions.channel_id`
 * is never touched), so nothing the pod writes there reaches the object's room.
 *
 * The stored name is only a claim: a holder whose session is not `active` is no
 * holder (derived at read time, nothing clears it).
 */
import { TRPCError } from "@trpc/server";
import {
  db,
  and,
  desc,
  eq,
  inArray,
  ne,
  drizzleSql,
  uuidFromTextSql,
  channels,
  ChannelStatus,
  ChannelType,
  focusSessions,
  sessionRunners,
} from "@synap/database";
import { resolveSessionTitle } from "@synap-core/types/focus-sessions";
import { isLikelyUUID } from "@synap-core/types/proposals";
import { sessionReadableWhere } from "../../access/session-visibility.js";
import {
  channelVisibilityWhere,
  isObjectRoomType,
  OBJECT_ROOM_CONTEXT_TYPES,
} from "../../utils/channel-visibility.js";
import { grantWriteDenial } from "../../utils/grant-write-check.js";
import { checkPermissionOrPropose } from "../../utils/permission-check.js";
import {
  assertObjectReadable,
  ensureObjectChannelFor,
  findObjectChannel,
  isObjectEditor,
  type ObjectRef,
} from "../comments/object-channel.js";

// Literal keys, not parameters: the text must match `channels_room_holder_idx`.
const holderSessionId = drizzleSql<
  string | null
>`(${channels.metadata} -> 'holder' ->> 'sessionId')`;
const isHeld = drizzleSql`(${channels.metadata} -> 'holder') IS NOT NULL`;

export interface ConversationHolder {
  sessionId: string;
  status: string;
  /** When its newest runner was last seen; null when none ever was. */
  lastSeenAt: string | null;
}

/**
 * The live holder of the room `channelId`, or null. FACTS ONLY, with NO reader
 * check: the caller checks who may see the room and the session before saying
 * anything about either.
 */
export async function conversationHolder(
  database: typeof db,
  channelId: string
): Promise<ConversationHolder | null> {
  const [row] = await database
    .select({ sessionId: focusSessions.id, status: focusSessions.status })
    .from(channels)
    .innerJoin(
      focusSessions,
      // The text is cast, never the key: the join walks the primary key.
      eq(focusSessions.id, uuidFromTextSql(holderSessionId))
    )
    .where(
      and(
        eq(channels.id, channelId),
        // Only an object's room has a holder: the same key on any other channel
        // (an imported conversation's own metadata) names nobody.
        eq(channels.channelType, ChannelType.GROUP),
        inArray(channels.contextObjectType, [...OBJECT_ROOM_CONTEXT_TYPES]),
        eq(channels.status, ChannelStatus.ACTIVE),
        eq(focusSessions.status, "active")
      )
    )
    .limit(1);
  if (!row) return null;
  const [runner] = await database
    .select({ lastSeenAt: sessionRunners.lastSeenAt })
    .from(sessionRunners)
    .where(eq(sessionRunners.sessionId, row.sessionId))
    .orderBy(desc(sessionRunners.lastSeenAt))
    .limit(1);
  return { ...row, lastSeenAt: runner?.lastSeenAt?.toISOString() ?? null };
}

/** The session in charge of an object's room, with its person. FACTS ONLY. */
export async function holderSessionOf(
  channelId: string
): Promise<{ id: string; userId: string } | null> {
  const holder = await conversationHolder(db, channelId);
  if (!holder) return null;
  const [session] = await db
    .select({ id: focusSessions.id, userId: focusSessions.userId })
    .from(focusSessions)
    .where(eq(focusSessions.id, holder.sessionId))
    .limit(1);
  return session ?? null;
}

/** The object rooms `sessionId` is named on that `userId` may still read. */
export async function heldRooms(sessionId: string, userId: string) {
  const rows = await db
    .select({
      channelId: channels.id,
      type: channels.contextObjectType,
      id: channels.contextObjectId,
    })
    .from(channels)
    .where(
      and(
        isHeld,
        eq(holderSessionId, sessionId),
        eq(channels.channelType, ChannelType.GROUP),
        eq(channels.status, ChannelStatus.ACTIVE),
        channelVisibilityWhere(userId)
      )
    );
  return rows.flatMap((r) =>
    isObjectRoomType(r.type) && r.id
      ? [{ channelId: r.channelId, type: r.type, id: r.id }]
      : []
  );
}

/**
 * The object room each of `sessionIds` holds (session id → room id), for a
 * caller that already reads those sessions. FACTS ONLY, no reader check.
 */
export async function heldRoomIds(
  sessionIds: readonly string[]
): Promise<Map<string, string>> {
  if (sessionIds.length === 0) return new Map();
  const rows = await db
    .select({ sessionId: holderSessionId, channelId: channels.id })
    .from(channels)
    .where(
      and(
        isHeld,
        inArray(holderSessionId, [...sessionIds]),
        eq(channels.channelType, ChannelType.GROUP),
        inArray(channels.contextObjectType, [...OBJECT_ROOM_CONTEXT_TYPES]),
        eq(channels.status, ChannelStatus.ACTIVE)
      )
    );
  return new Map(
    rows.flatMap((r) => (r.sessionId ? [[r.sessionId, r.channelId]] : []))
  );
}

export interface SessionHold {
  kind: ObjectRef["type"];
  id: string;
  name: string | null;
  /** The object's room. */
  channelId: string;
}

/** What the session is in charge of, as `userId` may see it. */
export async function readSessionHold(
  session: { id: string; status: string },
  userId: string
): Promise<SessionHold | null> {
  if (session.status !== "active") return null;
  const [room] = await heldRooms(session.id, userId);
  if (!room) return null;
  try {
    const { title } = await assertObjectReadable(userId, room);
    return {
      kind: room.type,
      id: room.id,
      name: title,
      channelId: room.channelId,
    };
  } catch (err) {
    // The room's owner or a member reads it without reading the object.
    if (err instanceof TRPCError && err.code === "NOT_FOUND") return null;
    throw err;
  }
}

/** A goal's conversation and who is in charge of it, for `tracks.get`. */
export async function readGoalConversation(
  trackId: string,
  reader: { userId: string; roster: boolean }
): Promise<{
  conversationId: string | null;
  lead: {
    sessionId: string;
    title: string;
    channelId: string | null;
    status: string;
  } | null;
}> {
  const room = await findObjectChannel({ type: "track", id: trackId });
  const holder = room ? await conversationHolder(db, room.id) : null;
  const session = holder
    ? await readableSession(holder.sessionId, reader)
    : null;
  return {
    conversationId: room?.id ?? null,
    lead: session
      ? {
          sessionId: session.id,
          title: resolveSessionTitle(session),
          channelId: session.channelId,
          status: session.status,
        }
      : null,
  };
}

async function readableSession(
  sessionId: string,
  reader: { userId: string; roster: boolean }
) {
  const [row] = await db
    .select({
      id: focusSessions.id,
      title: focusSessions.title,
      goal: focusSessions.goal,
      channelId: focusSessions.channelId,
      status: focusSessions.status,
    })
    .from(focusSessions)
    .where(and(eq(focusSessions.id, sessionId), sessionReadableWhere(reader)))
    .limit(1);
  return row ?? null;
}

export type SessionHoldResult =
  | { status: "held"; holds: ObjectRef & { channelId: string } }
  | { status: "released" }
  | { status: "proposed"; proposalId: string; reviewUrl?: string }
  | { status: "refused"; error: string };

const refused = (error: string): SessionHoldResult => ({
  status: "refused",
  error,
});

async function heldBy(
  holder: ConversationHolder,
  reader: { userId: string; roster: boolean }
): Promise<SessionHoldResult> {
  const session = await readableSession(holder.sessionId, reader);
  return refused(
    session
      ? `Already in the charge of session "${resolveSessionTitle(session)}" (${session.id}). Nothing was changed.`
      : "Already in the charge of another agent. Nothing was changed."
  );
}

async function releaseRooms(sessionId: string, keepRoomId?: string) {
  await db
    .update(channels)
    .set({ metadata: drizzleSql`${channels.metadata} - 'holder'` })
    .where(
      and(
        isHeld,
        eq(holderSessionId, sessionId),
        keepRoomId ? ne(channels.id, keepRoomId) : undefined
      )
    );
}

/**
 * THE door that sets (`holds`) or releases (`null`) what a session is in charge
 * of. One object per session, one live holder per object. The session must be
 * the person's; taking charge needs read AND write on the object. A live holder
 * is never replaced. `approvedProposalId`: the
 * replay of that proposal, which a person approved.
 */
export async function setSessionHold(p: {
  sessionId: string;
  userId: string;
  agentUserId?: string | null;
  holds: ObjectRef | null;
  approvedProposalId?: string;
}): Promise<SessionHoldResult> {
  const [session] = await db
    .select({
      status: focusSessions.status,
      workspaceId: focusSessions.workspaceId,
      projectId: focusSessions.projectId,
    })
    .from(focusSessions)
    .where(
      and(eq(focusSessions.id, p.sessionId), eq(focusSessions.userId, p.userId))
    )
    .limit(1);
  if (!session) return refused(`Focus session ${p.sessionId} not found`);
  const reader = { userId: p.userId, roster: !p.agentUserId };

  if (p.holds) {
    if (session.status !== "active") {
      return refused("Only an active session takes charge of an object.");
    }
    if (!isObjectRoomType(p.holds.type) || !isLikelyUUID(p.holds.id)) {
      return refused("holds is {kind: entity | document | track, id: <uuid>}.");
    }
    let workspaceId: string | null;
    try {
      ({ workspaceId } = await assertObjectReadable(p.userId, p.holds));
    } catch (err) {
      if (err instanceof TRPCError && err.code === "NOT_FOUND") {
        return refused(err.message);
      }
      throw err;
    }
    if (!(await isObjectEditor(p.userId, p.holds))) {
      return refused("Taking charge needs write access to the object.");
    }
    const denial = await grantWriteDenial({
      subjectType: p.holds.type,
      action: "update",
      workspaceId,
      data: { id: p.holds.id },
    });
    if (denial) return refused(denial);
    // Said before a proposal is filed for something that cannot apply.
    const existing = await findObjectChannel(p.holds);
    const live = existing ? await conversationHolder(db, existing.id) : null;
    if (live && live.sessionId !== p.sessionId) return heldBy(live, reader);
  }

  if (!p.approvedProposalId) {
    const perm = await checkPermissionOrPropose({
      userId: p.userId,
      agentUserId: p.agentUserId ?? undefined,
      sessionId: p.sessionId,
      workspaceId: session.workspaceId ?? undefined,
      projectId: session.projectId ?? undefined,
      subjectType: "focus_session",
      action: "update",
      data: { id: p.sessionId, holds: p.holds },
    });
    if ("denied" in perm && perm.denied) return refused(perm.reason);
    if ("proposalId" in perm) {
      return {
        status: "proposed",
        proposalId: perm.proposalId,
        reviewUrl: perm.reviewUrl,
      };
    }
  }

  if (!p.holds) {
    await releaseRooms(p.sessionId);
    return { status: "released" };
  }

  const room = await ensureObjectChannelFor(p.userId, p.holds);
  const [before] = await db
    .select({ sessionId: holderSessionId })
    .from(channels)
    .where(eq(channels.id, room.id))
    .limit(1);
  const stored = before?.sessionId ?? null;
  if (stored !== p.sessionId) {
    const live = await conversationHolder(db, room.id);
    if (live) return heldBy(live, reader);
    // COMPARE-AND-SET on the name just read: of two takers, one row update
    // lands; the other finds the name changed and writes nothing.
    const holder = {
      sessionId: p.sessionId,
      since: new Date().toISOString(),
    };
    const won = await db
      .update(channels)
      .set({
        metadata: drizzleSql`coalesce(${channels.metadata}, '{}'::jsonb) || jsonb_build_object('holder', ${JSON.stringify(holder)}::jsonb)`,
      })
      .where(
        and(
          eq(channels.id, room.id),
          drizzleSql`${holderSessionId} IS NOT DISTINCT FROM ${stored}`
        )
      )
      .returning({ id: channels.id });
    if (won.length === 0) {
      const winner = await conversationHolder(db, room.id);
      return winner
        ? heldBy(winner, reader)
        : refused("Someone else just changed who is in charge. Try again.");
    }
  }
  await releaseRooms(p.sessionId, room.id);
  return { status: "held", holds: { ...p.holds, channelId: room.id } };
}
