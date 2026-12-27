/**
 * Which record a deletion request deletes. The filing gate writes one id in
 * three places (`resolveProposalTargetId`): the row's `targetId`, the
 * envelope's own `targetId`, which `buildRequestFromProposal` prefers, and the
 * payload's `id`, which the approve executors read. A request holds together
 * only while they agree. Every delete door files its object's own `id`.
 *
 * Pure: no database, so the approve dispatch and the display both read it.
 */

/** `purge` deletes for good. */
const DELETIONS: ReadonlySet<string> = new Set(["delete", "purge"]);

export interface DeletionRow {
  proposalType?: string | null;
  targetId?: string | null;
  data?: unknown;
}

export function isDeletion(row: Pick<DeletionRow, "proposalType">): boolean {
  return !!row.proposalType && DELETIONS.has(row.proposalType);
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** Whether approving this deletion removes the target its page describes. */
export function deletesItsTarget(
  row: Pick<DeletionRow, "targetId" | "data">
): boolean {
  const envelope = record(row.data);
  const payload = record(envelope.data);
  return [envelope.targetId, envelope.id, payload.id].every(
    (id) => !id || id === row.targetId
  );
}
