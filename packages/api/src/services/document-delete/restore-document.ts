/**
 * RESTORE a soft-deleted document (plan 76ca8582): clears `deleted_at` and
 * nothing else. The delete removed nothing, so the body, the versions, the
 * releases and the current-release pointer are found as they were; its
 * conversation, archived by the delete, opens again.
 *
 * A person's act, never an agent's: the undo of a delete an agent asked for
 * belongs to whoever may decide on the document (`mayDecideOnDocument`, the
 * delete's own approval rule). Doors: tRPC `documents.restore` and the undo of
 * an approved delete (`proposals.revert`).
 *
 * THE WINDOW is the row itself: the daily purge removes a document 30 days
 * after its delete (`purge-deleted-documents.ts`), and never one with a
 * release, which therefore stays restorable. The restore is a compare-and-set
 * on `deleted_at`, so of a restore and a purge racing, one wins whole.
 */

import { TRPCError } from "@trpc/server";
import { assertTeamRoleMayWrite } from "../../utils/team-role-write-check.js";
import {
  db,
  and,
  eq,
  isNotNull,
  documents,
  getActingAgentUserId,
} from "@synap/database";
import { dispatchOwed, oweEvent } from "@synap/events";
import { auditLog } from "../../utils/audit-log.js";
import { reopenObjectChannels } from "../comments/object-channel.js";
import {
  isLibraryItem,
  loadDeletableDocument,
  mayDecideOnDocument,
} from "./delete-document.js";

export interface RestoreDocumentInput {
  documentId: string;
  /** The person restoring it. */
  userId: string;
  sessionId?: string | null;
}

export interface RestoreDocumentResult {
  documentId: string;
  title: string | null;
  /** False when it was already back (a restore that raced this one). */
  restored: boolean;
}

export async function restoreDocument(
  input: RestoreDocumentInput
): Promise<RestoreDocumentResult> {
  if (getActingAgentUserId()) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "Only a person can restore a deleted document. Ask them to undo the delete.",
    });
  }
  const doc = await loadDeletableDocument(input.documentId);
  // Not theirs to decide reads as absent: a deleted document is on no read.
  if (!doc || !(await mayDecideOnDocument(input.userId, doc))) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message:
        "This document cannot be restored: it was removed for good, or it is not yours to restore.",
    });
  }
  // Restoring undoes a delete: the person's team role is asked what the
  // governed delete asks (`document/delete`, `requestDocumentDelete`), so a
  // role that may not delete documents may not bring one back either.
  await assertTeamRoleMayWrite(input.userId, {
    subjectType: "document",
    action: "delete",
    workspaceId: doc.workspaceId,
    data: { id: doc.id },
  });
  if (isLibraryItem(doc.metadata)) {
    throw new TRPCError({
      code: "CONFLICT",
      message: "This is an item of the Library: restore it from the Library.",
    });
  }
  const already = { documentId: doc.id, title: doc.title, restored: false };
  if (!doc.deletedAt) return already;

  // The row and its fact commit together, and only a row this call really
  // brought back owes one.
  const owed = await db.transaction(async (tx) => {
    const rows = await tx
      .update(documents)
      .set({ deletedAt: null, updatedAt: new Date() })
      .where(and(eq(documents.id, doc.id), isNotNull(documents.deletedAt)))
      .returning({ id: documents.id });
    if (rows.length === 0) return null;
    return oweEvent(tx, {
      subjectType: "document",
      action: "restore",
      subjectId: doc.id,
      userId: input.userId,
      workspaceId: doc.workspaceId,
      sessionId: input.sessionId ?? null,
      data: { id: doc.id },
      delivery: "full",
    });
  });
  if (!owed) {
    // Nothing matched: restored meanwhile, or purged meanwhile.
    if (await loadDeletableDocument(doc.id)) return already;
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "This document was removed for good, so it cannot be restored.",
    });
  }
  await auditLog({
    subjectType: "document",
    action: "restore",
    phase: "completed",
    subjectId: doc.id,
    userId: input.userId,
    workspaceId: doc.workspaceId,
    sessionId: input.sessionId ?? null,
    data: { id: doc.id },
    id: owed.id,
    timestamp: owed.at,
  });
  await dispatchOwed(owed);
  await reopenObjectChannels("document", doc.id, doc.deletedAt);
  return { documentId: doc.id, title: doc.title, restored: true };
}
