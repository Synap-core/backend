/**
 * AN AGENT'S PROPOSED DECISION, read for the needs-you union as a row DERIVED
 * from its status (founder D1, 21 Dec 2026, plan aad5dabc S5): no stored card.
 * Accepting or rejecting a decision is a person-only status move
 * (`ensure-system-lifecycles.ts`), taken on the decision itself; the row's
 * door is the decision, and it lives exactly as long as the decision is
 * `proposed`: once the person moves it, the next read finds nothing.
 *
 * ONE read of the person's own agent-written decisions in `proposed` (the
 * projected lifecycle column), newest first, then ONE read of the open asks
 * that still carry any of them: a decision the decision-ask reactor asks as a
 * choose card (it has real alternatives) is that card's, never a second row.
 *
 * Drawn through the landed-needs half (`signals.ts`), the same floor-only
 * rule: the person's own objects, read under no lens.
 */

import {
  and,
  db,
  desc,
  drizzleSql,
  entities,
  eq,
  focusSessions,
  inArray,
  isNull,
  isNotNull,
  or,
} from "@synap/database";
import type { ExpectedOutput } from "@synap/playbooks";
import { rowsOf } from "../../utils/execute-rows.js";
import { OPEN_SESSION_STATUSES } from "@synap-core/types/focus-sessions";
import {
  DECISION_PROFILE_SLUG,
  isOpenDecisionAsk,
} from "../decisions/decision-ask-reactor.js";
import type { LandedNeedSignalInput } from "./needs-you-union.js";
import {
  ACCESS_REQUEST_SCAN_LIMIT,
  type AccessRequestHalf,
} from "./access-requests.js";

export async function listProposedDecisionsPerson(args: {
  userId: string;
}): Promise<AccessRequestHalf<LandedNeedSignalInput>> {
  const rows = await db
    .select({
      id: entities.id,
      title: entities.title,
      createdAt: entities.createdAt,
    })
    .from(entities)
    .where(
      and(
        eq(entities.userId, args.userId),
        eq(entities.type, DECISION_PROFILE_SLUG),
        eq(entities.status, "proposed"),
        isNull(entities.deletedAt),
        // An agent wrote it (`decisionHasAgentAuthor`): a person's own
        // proposed decision is their note, nobody asks them anything.
        or(
          isNotNull(entities.agentUserId),
          eq(entities.createdByKind, "ai_agent")
        )
      )
    )
    .orderBy(desc(entities.createdAt))
    .limit(ACCESS_REQUEST_SCAN_LIMIT + 1);
  const scanned = rows.slice(0, ACCESS_REQUEST_SCAN_LIMIT);
  if (scanned.length === 0) return { rows: [], truncated: false };

  // Only the slots that name one of these decisions, never a whole outputs list.
  const ids = scanned.map((r) => r.id);
  const slots = rowsOf<{ slot: ExpectedOutput }>(
    await db.execute(drizzleSql`
      SELECT o.value AS "slot"
        FROM ${focusSessions}
        CROSS JOIN LATERAL jsonb_array_elements(
          CASE WHEN jsonb_typeof(${focusSessions.expectedOutputs}) = 'array'
               THEN ${focusSessions.expectedOutputs} ELSE '[]'::jsonb END
        ) AS o(value)
       WHERE ${focusSessions.userId} = ${args.userId}
         AND ${inArray(focusSessions.status, [...OPEN_SESSION_STATUSES])}
         AND o.value ->> 'decisionId' IN (${drizzleSql.join(
           ids.map((id) => drizzleSql`${id}`),
           drizzleSql`, `
         )})`)
  );
  const asked = new Set(
    slots
      .map((r) => r.slot)
      .filter((s) => s?.decisionId && isOpenDecisionAsk(s, s.decisionId))
      .map((s) => s.decisionId!)
  );

  return {
    rows: scanned
      .filter((r) => !asked.has(r.id))
      .map((r) => ({
        kind: "decision" as const,
        id: r.id,
        name: r.title?.trim() ?? "",
        action: "decide" as const,
        landedAt: new Date(r.createdAt),
      })),
    truncated: rows.length > ACCESS_REQUEST_SCAN_LIMIT,
  };
}
