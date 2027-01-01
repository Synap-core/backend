/**
 * A request's person can be written after it was filed (a reading that failed
 * at filing, an agent's request handed to its person). What was drawn from it
 * follows: whoever it is not for loses its bell row, its person is told, and
 * the needs-you cards and their count are projected again.
 *
 * Runs after the write. A failure is logged and never undoes it: the
 * 5-minute sweep of the cards finds what this did not move.
 */
import { createLogger } from "@synap-core/core";
import {
  db,
  eq,
  personalRequestDataSql,
  personalRequestOwner,
  proposals,
} from "@synap/database";
import { isProposalUndecided } from "@synap-core/types/proposals/attention";
import { clearRequestFromOtherBells } from "../../notifications/mark-proposal-notifications-actioned.js";
import { notifyProposalCreatedOrdered } from "../../notifications/notify-proposal-created-ordered.js";
import { projectRequestNow } from "../signals/attention-projection/reactor.js";

const logger = createLogger({ module: "request-changed-person" });

export async function requestChangedPerson(
  proposalId: string,
  /** Whom it was filed for: they were told of it then. */
  before: string | null
): Promise<void> {
  try {
    const [row] = await db
      .select({
        status: proposals.status,
        targetType: proposals.targetType,
        proposalType: proposals.proposalType,
        subjectUserId: proposals.subjectUserId,
        createdBy: proposals.createdBy,
        workspaceId: proposals.workspaceId,
        agentUserId: proposals.agentUserId,
        sessionId: proposals.sessionId,
        data: personalRequestDataSql(),
      })
      .from(proposals)
      .where(eq(proposals.id, proposalId))
      .limit(1);
    if (!row || !isProposalUndecided(row.status)) return;
    const owner = personalRequestOwner(row);
    const others =
      owner === undefined
        ? []
        : await clearRequestFromOtherBells(proposalId, owner);
    if (owner && owner !== before) {
      // Told once: a person already told of it is not told again.
      // Through the ordered door, so the request's owed fact follows it.
      await notifyProposalCreatedOrdered({
        podWide: {
          proposalId,
          proposalType: `${row.targetType}.${row.proposalType}`,
          description: `${row.proposalType} ${row.targetType}`,
          agentUserId: row.agentUserId ?? undefined,
          sessionId: row.sessionId,
          onlyFor: owner,
        },
        proposalId,
      });
    }
    await projectRequestNow(proposalId, [
      ...new Set([before, owner, ...others].filter((id): id is string => !!id)),
    ]);
  } catch (err) {
    logger.warn(
      { err, proposalId },
      "a request's person was written, and what shows it did not follow"
    );
  }
}
