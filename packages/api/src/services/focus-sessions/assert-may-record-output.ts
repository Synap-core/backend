/**
 * What a create door of the output ledger asks before it writes a row: the
 * session it names is the caller's own (or their agent's), and they may see the
 * object the row points at (`isOutputRefVisible`, as the attach doors ask).
 *
 * Whose session it is comes from the stored row, never from an agent id the
 * request names. NOT_FOUND for both, as if the id named nothing.
 */
import { TRPCError } from "@trpc/server";
import { db, eq, focusSessions, ownerAndActor } from "@synap/database";
import { isUuid } from "@synap-core/types/property-render";
import { isOutputRefVisible } from "./assert-output-ref-visible.js";
import type { SessionArtifactKind } from "./record-session-artifact.js";

async function isOwnSession(sessionId: string, userId: string) {
  if (!isUuid(sessionId)) return false;
  const [session] = await db
    .select({ userId: focusSessions.userId })
    .from(focusSessions)
    .where(eq(focusSessions.id, sessionId))
    .limit(1);
  if (!session) return false;
  return (
    session.userId === userId ||
    (await ownerAndActor(db, session.userId)).ownerId === userId
  );
}

export async function assertMayRecordOutput(params: {
  /** The person the row belongs to. */
  userId: string;
  kind: SessionArtifactKind;
  refId?: string | null;
  sessionId?: string | null;
}): Promise<void> {
  const { userId, kind, refId, sessionId } = params;
  if (sessionId && !(await isOwnSession(sessionId, userId)))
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
