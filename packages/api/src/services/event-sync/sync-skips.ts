/**
 * Why a sync item came in and was not written, counted per reason (founder
 * decision "Skipped items in the feed", 16 Dec 2026: every skip is counted by
 * its rule or its cause; the per-rule samples come with the intake rules).
 * Pure: the shape writers and the runner share it.
 */

/** Items skipped, per reason. */
export type SyncSkipCounts = Record<string, number>;

/**
 * The causes a skip is counted under when no rule of the mapping names it. An
 * author's rule (`skipWhen`) is counted as `skip_when:<its condition>`.
 */
export const SKIP_REASONS = {
  /** The record has no id (or, for a dated record, no start). */
  incomplete: "incomplete",
  /** A contact with neither an email nor a phone: no strong identity. */
  noIdentity: "no_identity",
  /** A thread the connection's owner wrote nothing in. */
  notAParticipant: "not_a_participant",
  /** Mapped, but nothing in it is written (no entity). */
  nothingToWrite: "nothing_to_write",
  /** An edge naming a record the run does not hold. */
  danglingEdge: "dangling_edge",
  /** A matched record's refresh the connection's rule did not auto-approve. */
  refreshNotApproved: "refresh_not_approved",
  /** Still in the source, removed from the pod: not brought back by a sync. */
  removedFromPod: "removed_from_pod",
  /** A personal connection's item matched to a record others read: nothing written on it. */
  matchedToShared: "matched_to_a_shared_record",
} as const;

/**
 * The key a skip by the person's intake rule is counted under, beside the
 * author's `skip_when:<condition>`: `intake_rule:<rule key>`.
 */
export function intakeRuleReason(ruleKey: string): string {
  return `intake_rule:${ruleKey}`;
}

/** Count `n` skips of `reason`: its total and its reason. */
export function tallySkip(
  into: { skipped: number; skippedBy?: SyncSkipCounts },
  reason: string,
  n = 1
): void {
  if (n <= 0) return;
  into.skipped += n;
  const by = (into.skippedBy ??= {});
  by[reason] = (by[reason] ?? 0) + n;
}

/** Add a mapped page's skips (`mapItems`) to a run's counts. */
export function addMappedSkips(
  into: { skipped: number; skippedBy?: SyncSkipCounts },
  mapped: { skipped: number; skippedBy?: SyncSkipCounts }
): void {
  let named = 0;
  for (const [reason, n] of Object.entries(mapped.skippedBy ?? {})) {
    tallySkip(into, reason, n);
    named += n;
  }
  // A mapper that names no reason (or not every one): the rest stays counted.
  tallySkip(into, SKIP_REASONS.nothingToWrite, mapped.skipped - named);
}
