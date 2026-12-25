/**
 * Which record a deletion request deletes. The filing gate writes it twice,
 * from the same id (`resolveProposalTargetId`): the row's `targetId`, which
 * its page and every list describe, and the payload's `id`, which the approve
 * executors read. A request holds together only while the two agree.
 *
 * Pure: no database, so the approve dispatch and the display both read it.
 */

/** `purge` deletes for good. */
const DELETIONS: ReadonlySet<string> = new Set(["delete", "purge"]);

export interface DeletionRow {
  proposalType?: string | null;
  targetType?: string | null;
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
  row: Pick<DeletionRow, "targetType" | "targetId" | "data">
): boolean {
  const envelope = record(row.data);
  const payload = record(envelope.data);
  // A part filed under its parent (a role under its record) has the parent as
  // its target and its own id in the payload: the gate's rule, not a change.
  if (
    row.targetType !== "entity" &&
    row.targetType !== "document" &&
    [payload.documentId, payload.entityId].includes(row.targetId)
  )
    return true;
  return [payload.id, envelope.id].every((id) => !id || id === row.targetId);
}
