/**
 * Who is asking about updates. A pod admin answers for the pod; anybody else
 * for the items they may write themselves, through the same page and doors
 * (`UpdateViewer.own`). What an item says stays with the people who may write it.
 */
import { TRPCError } from "@trpc/server";
import type { PackageUpdateReceipt } from "@synap-core/types/package-updates";
import { isPodAdmin } from "../../utils/workspace-role.js";
import {
  mayWriteStandalone,
  type StandaloneKind,
} from "../capabilities/reconcile-standalone-configs-to-templates.js";
import type { UpdateViewer } from "./plan.js";
import { listPackageUpdateReceipts } from "./receipts.js";

export async function updateViewer(userId: string): Promise<UpdateViewer> {
  return (await isPodAdmin(userId)) ? { userId } : { userId, own: true };
}

/** An item with an owner of its own, who may not be the reader. */
const OWNED = new Set<string>(["view", "skill", "automation"]);

/**
 * The receipts this person may read. One of theirs always; for a pod admin,
 * also the others', but for an item they may not write, or that is gone: its
 * text before and after is in the receipt.
 */
export async function receiptsFor(
  viewer: UpdateViewer,
  opts: { slug?: string; limit?: number } = {}
): Promise<PackageUpdateReceipt[]> {
  const out: PackageUpdateReceipt[] = [];
  for (const r of await listPackageUpdateReceipts(opts)) {
    if (r.appliedBy?.id === viewer.userId) {
      out.push(r);
      continue;
    }
    if (viewer.own) continue;
    const rows = new Map(
      r.changes
        .filter((c) => OWNED.has(c.rowKind))
        .map((c) => [`${c.rowKind}:${c.rowId}`, c])
    );
    let readable = true;
    for (const c of rows.values())
      readable &&= await mayWriteStandalone({
        kind: c.rowKind as StandaloneKind,
        id: c.rowId,
        userId: viewer.userId,
      });
    if (readable) out.push(r);
  }
  return out;
}

/** Stops the updates of one item: a pod admin, or who may write it. */
export async function assertMayDetach(
  viewer: UpdateViewer,
  item: { kind: string; id: string }
): Promise<void> {
  if (!viewer.own) return;
  if (
    OWNED.has(item.kind) &&
    (await mayWriteStandalone({
      kind: item.kind as StandaloneKind,
      id: item.id,
      userId: viewer.userId,
    }))
  )
    return;
  throw new TRPCError({
    code: "FORBIDDEN",
    message: "This item is not yours to update.",
  });
}
