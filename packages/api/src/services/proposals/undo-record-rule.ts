/**
 * An undo writes on a record like any other change. The right to decide the
 * request belongs to whoever filed it; a record kept in no space belongs to
 * somebody, and putting it back is theirs to decide, or a pod admin's. One
 * kept in a space is put back by whoever writes in that space.
 * A status goes back through its own door, which asks the same; a role's own
 * fields are asked about before this (`roleUndoRefusal`).
 */
import { db, inArray } from "@synap/database";
import { TRPCError } from "@trpc/server";
import { entities } from "@synap/database/schema";
import { mayDecideOnRecord } from "../../utils/record-write-rule.js";
import { canWriteSpace } from "../../utils/workspace-write-access.js";
import type { ProposalRevertPlan } from "../../routers/proposals/revert.js";

/** The records that were there before the request, which its undo writes on. */
function recordsPutBack(plan: ProposalRevertPlan): string[] {
  switch (plan.kind) {
    case "restore-delete":
      return [plan.entityId];
    case "restore-records":
      return plan.records.map((record) => record.id);
    case "unmerge":
      return [plan.winnerId, plan.loserId];
    case "delete-creations":
      return [
        ...new Set(
          plan.propertyDiffs
            .filter((diff) => !diff.facetId)
            .map((diff) => diff.entityId)
        ),
      ];
    default:
      return [];
  }
}

export async function assertMayPutRecordsBack(
  plan: ProposalRevertPlan,
  userId: string
): Promise<void> {
  const ids = recordsPutBack(plan);
  if (ids.length === 0) return;
  const rows = await db
    .select({ userId: entities.userId, workspaceId: entities.workspaceId })
    .from(entities)
    .where(inArray(entities.id, ids))
    .limit(ids.length);
  // Asked once per owner and space: that is all the rule reads of a record.
  const places = new Map(
    rows.map((row) => [`${row.userId}|${row.workspaceId ?? ""}`, row])
  );
  for (const row of places.values()) {
    if (row.workspaceId && !(await canWriteSpace(db, row.workspaceId, userId)))
      throw new TRPCError({
        code: "FORBIDDEN",
        message:
          "This would change a record in a space where you do not edit. Ask somebody who does. Nothing was undone.",
      });
    await mayDecideOnRecord(row, userId, "record.undo");
  }
}
