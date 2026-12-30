/**
 * THE `unverified_fact` COVERAGE PASS (the Waits tick, every 5 minutes): a
 * request about ONE unverified change that was filed before the pod could ask
 * GitHub gets the Wait a new claim gets, due now. Its effect
 * (`ask-after-wait.ts`) then does the rest: true or false ends the request, and
 * what GitHub can't be asked joins its repository's one request.
 *
 * The fact is the one stored on the request, never read again from its source.
 * Each request is covered once: a Wait that ended since it was filed counts.
 */
import {
  and,
  asc,
  db,
  drizzleSql,
  eq,
  inArray,
  isNotNull,
  ProposalStatus,
  proposals,
  waits,
} from "@synap/database";
import { UNVERIFIED_FACT_WAIT_ORIGIN } from "@synap-core/types/waits";
import { judgeWaitNow } from "@synap/jobs/workers/waits-wake.js";
import {
  ACCEPT_FACT_KEY,
  ACCEPT_FACT_PROPOSAL_TYPE,
  ACCEPT_FACT_TARGET_TYPE,
  ACCEPT_TARGET_KEY,
  acceptableFactOf,
  retireAcceptFactProposals,
} from "../observations/accept-unverified-fact.js";
import { waitToAsk } from "../observations/wait-before-asking.js";
import { CHECKED_FACT_TYPES, type FollowedFact } from "./run-observation.js";

/** Requests one pass covers: well under the checks a person gets an hour. */
export const PENDING_ASKS_PAGE = 20;

export async function coverPendingAsks(
  now: Date = new Date()
): Promise<{ checked: number; armed: number }> {
  const uncovered = drizzleSql`NOT EXISTS (SELECT 1 FROM ${waits}
    WHERE ${waits.subjectType} = 'observation'
      AND ${waits.subjectPart} = ${proposals.subjectUserId}
      AND ${waits.origin} = ${UNVERIFIED_FACT_WAIT_ORIGIN}
      AND ${waits.subjectId} IN (${proposals.data}->>${ACCEPT_TARGET_KEY}, ${proposals.data}->>${ACCEPT_FACT_KEY})
      AND (${waits.state} = 'waiting' OR ${waits.createdAt} >= ${proposals.createdAt}))`;
  const rows = await db
    .select({
      eventId: proposals.targetId,
      userId: proposals.subjectUserId,
      factKey: drizzleSql<string>`${proposals.data}->>${ACCEPT_FACT_KEY}`,
      observation: drizzleSql<unknown>`${proposals.data}->'observation'`,
    })
    .from(proposals)
    .where(
      and(
        eq(proposals.targetType, ACCEPT_FACT_TARGET_TYPE),
        eq(proposals.proposalType, ACCEPT_FACT_PROPOSAL_TYPE),
        eq(proposals.status, ProposalStatus.PENDING),
        isNotNull(proposals.subjectUserId),
        inArray(
          drizzleSql<string>`${proposals.data}#>>'{observation,type}'`,
          CHECKED_FACT_TYPES
        ),
        // One with no key can't be matched to a copy: it stays the person's.
        drizzleSql`${proposals.data}->>${ACCEPT_FACT_KEY} NOT LIKE 'event:%'`,
        uncovered
      )
    )
    .orderBy(asc(proposals.createdAt), asc(proposals.id))
    .limit(PENDING_ASKS_PAGE);

  let armed = 0;
  for (const row of rows) {
    const { factKey } = row;
    const stored = acceptableFactOf({ observation: row.observation });
    const userId = row.userId!;
    if (!stored) continue;
    const fact: FollowedFact = {
      eventType: stored.type,
      data: { ...stored.data, subjectRef: stored.subjectRef },
      userId,
      producerAgentUserId: null,
      eventId: row.eventId,
      grant: null,
      factKey,
      subjectType: stored.subjectType,
      workspaceId: stored.workspaceId,
      occurredAt: stored.occurredAt,
    };
    const waitId = await waitToAsk(fact, null, now, 0);
    if (waitId) {
      armed += 1;
      await judgeWaitNow(waitId);
    } else {
      // A verified copy is already here: nothing is left to ask.
      await retireAcceptFactProposals({ userId, factKey });
    }
  }
  return { checked: rows.length, armed };
}
