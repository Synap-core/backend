/**
 * WHICH STEPS OF A REQUEST LANDED BEFORE. Approved again after part of it
 * applied, a request links what landed by the id its record names, and files
 * the rest. The link step follows that id, so it is asked here, as an
 * undo asks: the record was made by this request (its own row says so), or the
 * approver may write it. A step whose id is neither did not land: it is filed
 * as the card shows it.
 *
 * Asked of every request, waiting or partly applied.
 */
import { db } from "@synap/database";
import { notTheirsToUndo } from "../reversibility/theirs-to-undo.js";
import type {
  CompleteMaterializedRecord,
  MaterializedOpRecord,
} from "./stamp-materialized.js";

export async function withStepsItLanded<T extends object | null | undefined>(
  proposal: { id: string; data: T },
  approverId: string
): Promise<T> {
  const record = (
    proposal.data as { materialized?: CompleteMaterializedRecord } | null
  )?.materialized;
  if (!record?.byOp || typeof record.byOp !== "object") return proposal.data;
  const steps = Object.entries(record.byOp).flatMap(([key, step]) =>
    typeof step?.entityId === "string"
      ? [{ key, target: { kind: "entity" as const, id: step.entityId } }]
      : []
  );
  if (steps.length === 0) return proposal.data;
  const refused = await notTheirsToUndo(
    db,
    steps.map((s) => s.target),
    { userId: approverId, sourceProposalId: proposal.id, inSpace: "editor" }
  );
  if (refused.size === 0) return proposal.data;
  const left = new Set(
    steps.filter((s) => refused.has(s.target)).map((s) => s.key)
  );
  const byOp: Record<string, MaterializedOpRecord> = Object.fromEntries(
    Object.entries(record.byOp).filter(([key]) => !left.has(key))
  );
  return { ...proposal.data, materialized: { ...record, byOp } };
}
