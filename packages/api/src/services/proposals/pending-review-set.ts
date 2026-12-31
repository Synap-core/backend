/**
 * The read behind an MCP write's `reviewSetUrl` (`routers/mcp/review-set.ts`):
 * one agent's proposals still PENDING in a set of sessions.
 *
 * THE FLOOR IS THE AGENT: `agent_user_id` equals the calling agent, the id
 * the MCP door authenticated (never a model-supplied value). Another agent's
 * proposals, even its owner's or a teammate's in the same session, are never
 * in the set; nor is a proposal of another session.
 */
import { readableOrFiledFor } from "./filer-view.js";
import {
  db,
  proposals,
  ProposalStatus,
  and,
  eq,
  inArray,
  desc,
  drizzleSql,
  personalRequestVisibleWhere,
} from "@synap/database";
import type { ProposalOpenFacts } from "@synap-core/types/proposals";
import { isUuid } from "@synap-core/types/property-render";

export interface PendingReviewSet {
  /** At most `limit` ids: `leadIds` still pending first, then the newest. */
  ids: string[];
  /** How many are pending in all (may exceed `ids.length`). */
  pending: number;
  /** What the open-target rule reads of each id, with when it was filed. */
  facts: Array<ProposalOpenFacts & { createdAt: Date }>;
}

/**
 * `proposals.data` is megabytes for a few thousand rows (read-performance,
 * `proposal-data-whole`), and the open-target rule reads only these keys of
 * it: `changeType` (the verb), `viewId` (the board a whiteboard change opens
 * on), `operations` (graph: is it an array), and the
 * update-pack marks `schema` / `batchId` / `items` (is it an array), at the
 * top or one level down under `data`. So the read carries those keys, the
 * two arrays as empty arrays (their length is never read), in the stored shape.
 */
function openKeysOf(data: ReturnType<typeof drizzleSql>) {
  const emptyIfArray = (v: ReturnType<typeof drizzleSql>) =>
    drizzleSql`CASE WHEN jsonb_typeof(${v}) = 'array' THEN '[]'::jsonb END`;
  const pack = (d: ReturnType<typeof drizzleSql>) =>
    drizzleSql`'viewId', ${d} -> 'viewId', 'schema', ${d} -> 'schema', 'batchId', ${d} -> 'batchId', 'items', ${emptyIfArray(drizzleSql`${d} -> 'items'`)}`;
  return drizzleSql<unknown>`jsonb_build_object(
    'changeType', ${data} -> 'changeType',
    'operations', ${emptyIfArray(drizzleSql`${data} -> 'operations'`)},
    ${pack(data)},
    'data', jsonb_build_object(${pack(drizzleSql`(${data} -> 'data')`)})
  )`;
}

export async function pendingReviewSet(input: {
  agentUserId: string;
  /** The person the set is shown to. */
  userId: string;
  sessionIds: readonly string[];
  /** Ids that lead the set when still pending (the call's own proposals). */
  leadIds: readonly string[];
  limit: number;
}): Promise<PendingReviewSet> {
  // Shape checks BEFORE the uuid-typed read: a 22P02 is no answer.
  const sessionIds = [...new Set(input.sessionIds)].filter(isUuid);
  const leadIds = [...new Set(input.leadIds)].filter(isUuid);
  if (!input.agentUserId || sessionIds.length === 0 || input.limit < 1) {
    return { ids: [], pending: 0, facts: [] };
  }
  const rows = await db
    .select({
      id: proposals.id,
      status: proposals.status,
      proposalType: proposals.proposalType,
      targetType: proposals.targetType,
      targetId: proposals.targetId,
      data: openKeysOf(drizzleSql`${proposals.data}`),
      createdAt: proposals.createdAt,
      pending: drizzleSql<number>`count(*) over ()`.mapWith(Number),
      readable: drizzleSql<boolean>`${personalRequestVisibleWhere(input.userId)}`,
    })
    .from(proposals)
    .where(
      and(
        eq(proposals.status, ProposalStatus.PENDING),
        eq(proposals.agentUserId, input.agentUserId),
        // Theirs on another's account: it counts, or it is filed again.
        readableOrFiledFor(input.userId),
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
  return {
    ids: rows.map((r) => r.id),
    pending: rows[0]?.pending ?? 0,
    // Of those, an id and nothing else.
    facts: rows
      .filter((r) => r.readable)
      .map(({ pending: _pending, readable: _readable, ...facts }) => facts),
  };
}
