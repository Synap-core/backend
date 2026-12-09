/**
 * The read behind an MCP write's `reviewSetUrl` (`routers/mcp/review-set.ts`):
 * one agent's proposals still PENDING in a set of sessions.
 *
 * THE FLOOR IS THE AGENT: `agent_user_id` equals the calling agent, the id
 * the MCP door authenticated (never a model-supplied value). Another agent's
 * proposals, even its owner's or a teammate's in the same session, are never
 * in the set; nor is a proposal of another session.
 */
import {
  db,
  proposals,
  ProposalStatus,
  and,
  eq,
  inArray,
  desc,
  drizzleSql,
} from "@synap/database";
import { isUuid } from "@synap-core/types/property-render";

export interface PendingReviewSet {
  /** At most `limit` ids: `leadIds` still pending first, then the newest. */
  ids: string[];
  /** How many are pending in all (may exceed `ids.length`). */
  pending: number;
}

export async function pendingReviewSet(input: {
  agentUserId: string;
  sessionIds: readonly string[];
  /** Ids that lead the set when still pending (the call's own proposals). */
  leadIds: readonly string[];
  limit: number;
}): Promise<PendingReviewSet> {
  // Shape checks BEFORE the uuid-typed read: a 22P02 is no answer.
  const sessionIds = [...new Set(input.sessionIds)].filter(isUuid);
  const leadIds = [...new Set(input.leadIds)].filter(isUuid);
  if (!input.agentUserId || sessionIds.length === 0 || input.limit < 1) {
    return { ids: [], pending: 0 };
  }
  const rows = await db
    .select({
      id: proposals.id,
      pending: drizzleSql<number>`count(*) over ()`.mapWith(Number),
    })
    .from(proposals)
    .where(
      and(
        eq(proposals.status, ProposalStatus.PENDING),
        eq(proposals.agentUserId, input.agentUserId),
        inArray(proposals.sessionId, sessionIds)
      )
    )
    .orderBy(
      ...(leadIds.length > 0
        ? [desc(drizzleSql`${inArray(proposals.id, leadIds)}`)]
        : []),
      desc(proposals.createdAt),
      desc(proposals.id)
    )
    .limit(input.limit);
  return { ids: rows.map((r) => r.id), pending: rows[0]?.pending ?? 0 };
}
