/**
 * What a create door of the output ledger asks before it writes a row: the
 * session it names is one the caller may write in (`mayWriteInSession`), and
 * they may see the object the row points at (`isOutputRefVisible`). NOT_FOUND for both, as if the id named nothing.
 */
import { TRPCError } from "@trpc/server";
import { db, eq, focusSessions } from "@synap/database";
import { isUuid } from "@synap-core/types/property-render";
import { isOutputRefVisible } from "./assert-output-ref-visible.js";
import { mayWriteInSession } from "./may-write-in-session.js";
import type { SessionArtifactKind } from "./record-session-artifact.js";

async function mayRecordOn(
  sessionId: string,
  caller: { userId: string; agentUserId?: string | null }
) {
  if (!isUuid(sessionId)) return false;
  const [session] = await db
    .select({
      id: focusSessions.id,
      userId: focusSessions.userId,
      workspaceId: focusSessions.workspaceId,
      agentIds: focusSessions.agentIds,
    })
    .from(focusSessions)
    .where(eq(focusSessions.id, sessionId))
    .limit(1);
  return !!session && mayWriteInSession(session, caller);
}

export async function assertMayRecordOutput(params: {
  /** The person the row belongs to. */
  userId: string;
  /** The agent the key proves, never one a request names. */
  agentUserId?: string | null;
  kind: SessionArtifactKind;
  refId?: string | null;
  sessionId?: string | null;
}): Promise<void> {
  const { userId, agentUserId, kind, refId, sessionId } = params;
  if (sessionId && !(await mayRecordOn(sessionId, { userId, agentUserId })))
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `Focus session ${sessionId} not found`,
    });
  if (refId && !(await isOutputRefVisible({ userId, kind, refId })))
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `No ${kind} ${refId} you can access`,
    });
}
