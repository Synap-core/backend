/**
 * Who is asking about updates. A pod admin answers for the pod; anybody else
 * for the items they may write themselves, through the same page and doors
 * (`UpdateViewer.own`). What an item says stays with the people who may write it.
 */
import { TRPCError } from "@trpc/server";
import type { PackageUpdateReceipt } from "@synap-core/types/package-updates";
import { isPodAdmin } from "../../utils/workspace-role.js";
import {
  isPersonsKind,
  mayWriteStandalone,
} from "../capabilities/reconcile-standalone-configs-to-templates.js";
import type { UpdateViewer } from "./plan.js";
import { listPackageUpdateReceipts } from "./receipts.js";

export async function updateViewer(userId: string): Promise<UpdateViewer> {
  return (await isPodAdmin(userId)) ? { userId } : { userId, own: true };
}

/** The newest receipts read to find the ones this person may read. */
const READ_MAX = 200;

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
  const limit = opts.limit ?? 50;
  // Read further than asked: what is not theirs is left out after.
  const read = await listPackageUpdateReceipts({ ...opts, limit: READ_MAX });
  for (const r of read) {
    if (out.length === limit) break;
    if (r.appliedBy?.id === viewer.userId) {
      out.push(r);
      continue;
    }
    if (viewer.own) continue;
    let readable = true;
    const seen = new Set<string>();
    for (const c of r.changes) {
      if (!isPersonsKind(c.rowKind) || seen.has(c.rowId)) continue;
      seen.add(c.rowId);
      readable &&= await mayWriteStandalone({
        kind: c.rowKind,
        id: c.rowId,
        userId: viewer.userId,
      });
    }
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
    isPersonsKind(item.kind) &&
    (await mayWriteStandalone({
      kind: item.kind,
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
