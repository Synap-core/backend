/**
 * Pending proposals filed before every proposal bound a session have
 * `session_id` NULL and no marker: nothing would ever bind them. This does, at
 * boot.
 *
 * No rule of its own. A row ABOUT an existing session keeps it (as the gate
 * files a session's update). Every other row is marked as the insert door
 * marks one (`sessionBindPending`) and bound by `bindPendingProposalSession`,
 * the live filing's second step (`sessionForAsk`, `derived`).
 *
 * Idempotent: a bound row is never selected again, and a row left marked (a
 * failure, a crash) is picked up by the next run. A row with no person behind
 * it stays unbound, as a live filing does.
 */
import { createLogger } from "@synap-core/core";
import {
  db,
  and,
  asc,
  eq,
  gt,
  inArray,
  isNull,
  drizzleSql,
  proposals,
  focusSessions,
  ProposalStatus,
  bindPendingProposalSession,
} from "@synap/database";
import { isUuid } from "@synap-core/types/property-render";
import { PodCareHeldError } from "../focus-sessions/standing-sessions.js";

const logger = createLogger({ module: "bind-legacy-pending-proposals" });

const BATCH = 200;
const SESSION_TARGET_TYPES = new Set(["focus_session", "session"]);
/** `SESSION_BIND_PENDING_KEY` of `@synap/database`'s binder. */
const PENDING_KEY = "sessionBindPending";

const unbound = () =>
  and(
    eq(proposals.status, ProposalStatus.PENDING),
    isNull(proposals.sessionId)
  );

export async function bindLegacyPendingProposals(
  batchSize: number = BATCH
): Promise<{
  scanned: number;
  keptTarget: number;
  bound: number;
  skipped: number;
  failed: number;
}> {
  const counts = {
    scanned: 0,
    keptTarget: 0,
    bound: 0,
    skipped: 0,
    failed: 0,
  };
  // A rule of the owner's holds their Pod care start: asking again for their
  // next row would only file that session proposal again.
  const held = new Set<string>();
  let after: string | null = null;

  for (;;) {
    const rows: Array<{
      id: string;
      targetType: string;
      targetId: string | null;
      subjectUserId: string | null;
      agentUserId: string | null;
    }> = await db
      .select({
        id: proposals.id,
        targetType: proposals.targetType,
        targetId: proposals.targetId,
        subjectUserId: proposals.subjectUserId,
        agentUserId: proposals.agentUserId,
      })
      .from(proposals)
      .where(and(unbound(), after ? gt(proposals.id, after) : undefined))
      .orderBy(asc(proposals.id))
      .limit(batchSize);
    if (rows.length === 0) break;
    after = rows[rows.length - 1]!.id;
    counts.scanned += rows.length;

    const targetIds = rows
      .filter((r) => SESSION_TARGET_TYPES.has(r.targetType))
      .map((r) => r.targetId)
      .filter((id): id is string => !!id && isUuid(id));
    const existing = new Set(
      targetIds.length
        ? (
            await db
              .select({ id: focusSessions.id })
              .from(focusSessions)
              .where(inArray(focusSessions.id, targetIds))
          ).map((s) => s.id)
        : []
    );

    for (const row of rows) {
      try {
        if (
          SESSION_TARGET_TYPES.has(row.targetType) &&
          row.targetId &&
          existing.has(row.targetId)
        ) {
          await db
            .update(proposals)
            .set({
              sessionId: row.targetId,
              data: drizzleSql`${proposals.data} - ${PENDING_KEY}::text`,
            })
            .where(and(eq(proposals.id, row.id), unbound()));
          counts.keptTarget++;
          continue;
        }
        if (row.subjectUserId && held.has(row.subjectUserId)) {
          counts.skipped++;
          continue;
        }
        const cause = row.agentUserId ? "agent-unsessioned" : "system-scan";
        // A marker already there keeps its own cause.
        await db
          .update(proposals)
          .set({
            data: drizzleSql`jsonb_build_object(${PENDING_KEY}::text, ${cause}::text) || ${proposals.data}`,
          })
          .where(and(eq(proposals.id, row.id), unbound()));
        if (await bindPendingProposalSession(db, row.id)) counts.bound++;
        else counts.skipped++;
      } catch (err) {
        counts.failed++;
        if (err instanceof PodCareHeldError && row.subjectUserId) {
          held.add(row.subjectUserId);
        }
        logger.warn(
          { err, proposalId: row.id },
          "could not bind a pending proposal to a session (retried at the next boot)"
        );
      }
    }
  }
  return counts;
}
