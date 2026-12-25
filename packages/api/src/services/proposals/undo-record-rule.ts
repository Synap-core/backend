/**
 * An undo writes on a record like any other change. The right to decide the
 * request belongs to whoever filed it; a record kept in no space belongs to
 * somebody, and putting it back is theirs to decide, or a pod admin's.
 * A status goes back through its own door, which asks the same.
 */
import { db, inArray } from "@synap/database";
import { entities } from "@synap/database/schema";
import { mayDecideOnRecord } from "../../utils/record-write-rule.js";
import { correctionSpace } from "../../utils/shared-role-change.js";
import type { ProposalRevertPlan } from "../../routers/proposals/revert.js";

/** The records that were there before the request, which its undo writes on. */
function recordsPutBack(plan: ProposalRevertPlan): string[] {
  switch (plan.kind) {
    case "restore-delete":
      return [plan.entityId];
    case "unmerge":
      return [plan.winnerId, plan.loserId];
    case "delete-creations":
      return [...new Set(plan.propertyDiffs.map((diff) => diff.entityId))];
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
    .select({
      id: entities.id,
      type: entities.type,
      profileId: entities.profileId,
      userId: entities.userId,
      workspaceId: entities.workspaceId,
    })
    .from(entities)
    .where(inArray(entities.id, ids))
    .limit(ids.length);
  const diffs = plan.kind === "delete-creations" ? plan.propertyDiffs : [];
  for (const row of rows) {
    // Whoever may correct these fields puts them back too.
    const mine = diffs.filter((diff) => diff.entityId === row.id);
    const fields = Object.assign(
      {},
      ...mine.map((d) => ({ ...d.before, ...d.after }))
    ) as Record<string, unknown>;
    const other = mine.some((d) =>
      Object.keys(d.fields?.before ?? {}).some(
        (key) => key !== "title" && key !== "preview"
      )
    );
    if (
      mine.length > 0 &&
      !other &&
      (await correctionSpace(row, { properties: fields }, userId, null))
    )
      continue;
    await mayDecideOnRecord(row, userId);
  }
}
