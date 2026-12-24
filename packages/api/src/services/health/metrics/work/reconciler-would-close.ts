/**
 * work.reconciler_would_close — what the reconciler, in SHADOW, recorded it
 * would have closed (reconciler slice 3), and what became of each since.
 *
 * It is the check before a type is switched on: a request APPROVED after the
 * shadow said it had nothing left to decide is one the rule may be wrong
 * about, so those lead the sample.
 *
 * Population: the whole pod. Window: all records. Cadence: daily.
 * Marks: neutral. A failed read throws: "none" and "could not tell" are
 * different facts.
 */

import { db, proposals, waits, and, eq, inArray } from "@synap/database";
import { UNDECIDED_PROPOSAL_STATUSES } from "@synap-core/types/proposals/attention";
import { RECONCILER_WAIT_ORIGIN } from "@synap-core/types/waits";
import { SHADOW_WOULD_CLOSE } from "../../../proposals/close-moot-proposal.js";
import type {
  MetricContext,
  MetricDefinition,
  MetricSampleRef,
  MetricValue,
} from "../types.js";

const SAMPLE_MAX = 10;
const APPROVED = new Set(["approved", "auto_approved"]);

export interface RecordedRequest {
  id: string;
  /** Null when the request no longer exists. */
  status: string | null;
  proposalType: string | null;
}

/** PURE: the reading from the requests the shadow recorded. */
export function shapeWouldClose(
  recorded: readonly RecordedRequest[]
): MetricValue {
  const isOpen = (r: RecordedRequest) =>
    (UNDECIDED_PROPOSAL_STATUSES as readonly string[]).includes(r.status ?? "");
  const approved = recorded.filter((r) => APPROVED.has(r.status ?? ""));
  const open = recorded.filter(isOpen);
  const sample: MetricSampleRef[] = [...approved, ...open]
    .slice(0, SAMPLE_MAX)
    .map((r) => ({
      kind: "proposal",
      id: r.id,
      label: `A recorded ${r.proposalType} request`,
      note: APPROVED.has(r.status ?? "")
        ? "approved after it was recorded: check the rule"
        : "still open",
    }));
  return {
    value: recorded.length,
    breakdown: {
      still_open: open.length,
      approved_after: approved.length,
      ended_otherwise: recorded.length - open.length - approved.length,
    },
    ...(sample.length > 0 ? { sample } : {}),
    mark: "neutral",
    reason:
      recorded.length === 0
        ? "The reconciler has recorded no request it would close."
        : `The reconciler would have closed ${recorded.length}: ${open.length} still open, ${approved.length} approved afterwards.`,
  };
}

export async function readReconcilerWouldClose(
  _ctx: MetricContext
): Promise<MetricValue> {
  const marks = await db
    .select({ subjectId: waits.subjectId })
    .from(waits)
    .where(
      and(
        eq(waits.origin, RECONCILER_WAIT_ORIGIN),
        eq(waits.subjectType, "proposal"),
        eq(waits.outcomeCode, SHADOW_WOULD_CLOSE)
      )
    );
  const ids = [...new Set(marks.map((m) => m.subjectId))];
  const rows = ids.length
    ? await db
        .select({
          id: proposals.id,
          status: proposals.status,
          proposalType: proposals.proposalType,
        })
        .from(proposals)
        .where(inArray(proposals.id, ids))
    : [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  return shapeWouldClose(
    ids.map((id) => ({
      id,
      status: byId.get(id)?.status ?? null,
      proposalType: byId.get(id)?.proposalType ?? null,
    }))
  );
}

export const reconcilerWouldCloseMetric: MetricDefinition = {
  key: "work.reconciler_would_close",
  section: "work",
  label: "What the reconciler would close",
  unit: "count",
  cadence: "daily",
  windowDays: 0,
  subject: "proposal",
  read: readReconcilerWouldClose,
};
