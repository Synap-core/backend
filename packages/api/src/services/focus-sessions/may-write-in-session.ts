/**
 * Who may put something into a session: its owner (an agent's session is also
 * its person's); and, where they may write in the session's space, an agent the
 * session was handed to and a person seated in its room, themselves. A seat in
 * the space alone is not a part in the work.
 *
 * Callers answer "not found" on false: the session is not theirs to know of.
 */
import {
  and,
  db,
  eq,
  focusSessions,
  getActingAgentUserId,
  getRequestGrant,
  ownerAndActor,
} from "@synap/database";
import { canWrite, userPrincipal } from "../../access/door.js";
import { sessionRosterMemberWhere } from "../../access/session-visibility.js";

export interface WritableSession {
  id: string;
  userId: string;
  workspaceId: string | null;
  agentIds: string[] | null;
}

/** The session is the person's own, or an agent of theirs holds it. */
export async function ownsSession(
  session: Pick<WritableSession, "userId">,
  userId: string
): Promise<boolean> {
  return (
    session.userId === userId ||
    (await ownerAndActor(db, session.userId)).ownerId === userId
  );
}

export async function mayWriteInSession(
  session: WritableSession,
  caller: {
    userId: string;
    /** The agent the key proves, never one a request names. */
    agentUserId?: string | null;
  }
): Promise<boolean> {
  const { userId, agentUserId } = caller;
  if (await ownsSession(session, userId)) return true;
  if (
    !session.workspaceId ||
    !(await canWrite(userPrincipal(userId), { workspace: session.workspaceId }))
  )
    return false;
  if (agentUserId && session.agentIds?.includes(agentUserId)) return true;
  // The chair is the person's own: an agent or a key of theirs has none, as on
  // the read doors (`rosterReadFor`). Asked here too for a door that names no
  // agent.
  if (agentUserId || getActingAgentUserId() || getRequestGrant()) return false;
  const [seated] = await db
    .select({ id: focusSessions.id })
    .from(focusSessions)
    .where(
      and(eq(focusSessions.id, session.id), sessionRosterMemberWhere(userId))
    )
    .limit(1);
  return !!seated;
}
