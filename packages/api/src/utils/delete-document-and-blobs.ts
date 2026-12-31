/**
 * deleteDocumentAndBlobs — the ONE door for removing a document row together with
 * every object it owns in storage.
 *
 * WHY THIS EXISTS. `documents.delete` did this correctly (it is a soft delete
 * since; the purge of a deleted document is a caller here); `views.delete` did NOT.
 * Deleting a whiteboard ran a bare `db.delete(documents)` with no storage call, so:
 *
 *   · the board's full tldraw snapshot (`whiteboards/{userId}/{documentId}.json`,
 *     written by `packages/realtime/src/yjs-server.ts`) was orphaned in MinIO
 *     permanently — nothing lists it, nothing counts it, nothing reclaims it; and
 *   · `document_versions.documentId` is `ON DELETE CASCADE`
 *     (`packages/database/src/schema/documents.ts`), so the version rows were dropped
 *     FIRST, taking with them the only record of their own `storageKey`s. Those blobs
 *     leaked too, and became unreachable in the same statement.
 *
 * There is no reaper anywhere that would have caught either: `pod-hygiene-sweep`
 * derives blob keys FROM `documents` rows it is about to delete, so a blob whose row
 * is already gone is invisible to it, and no worker scans storage.
 *
 * Callers must have already authorized the delete — this helper performs NO
 * permission check. It is deliberately about bytes, not about who may remove them.
 *
 * Storage deletes use `allSettled`: a blob that is already absent must not abort the
 * rest of the cleanup, and the row is gone regardless. A failure here leaks an object
 * (recoverable, and no worse than today) rather than leaving a live row pointing at
 * deleted bytes (unrecoverable).
 */

import {
  db,
  and,
  eq,
  documents,
  documentVersions,
  pagePreviewKeys,
} from "@synap/database";
import type { SQL } from "drizzle-orm";
import { storage } from "@synap/storage";
import { archiveObjectChannels } from "../services/comments/object-channel.js";

/** Returns whether a row was removed: false when none matched, and then no file is touched. */
export async function deleteDocumentAndBlobs(
  documentId: string,
  /** `onlyWhere`: remove the row only while it still holds, in the same statement. */
  opts: { onlyWhere?: SQL } = {}
): Promise<boolean> {
  // Read the version keys BEFORE the row is deleted — the CASCADE removes them.
  const doc = await db.query.documents.findFirst({
    where: eq(documents.id, documentId),
    columns: { id: true, storageKey: true, metadata: true },
  });
  if (!doc) return false;

  const versions = await db.query.documentVersions.findMany({
    where: eq(documentVersions.documentId, documentId),
    columns: { storageKey: true },
  });

  const removed = await db
    .delete(documents)
    .where(and(eq(documents.id, documentId), opts.onlyWhere))
    .returning({ id: documents.id });
  if (removed.length === 0) return false;
  // The document's conversation outlives it, archived (Documents v2).
  await archiveObjectChannels("document", [documentId]);

  const keys = [
    doc.storageKey,
    ...versions.map((v) => v.storageKey),
    ...pagePreviewKeys(doc.metadata),
  ].filter((k): k is string => !!k);

  const results = await Promise.allSettled(keys.map((k) => storage.delete(k)));
  const failed = results.filter((r) => r.status === "rejected").length;
  if (failed > 0) {
    // Loud, not silent: a leaked object is the exact failure mode this file exists
    // to close, so it must be visible in logs rather than swallowed.
    console.error(
      `[deleteDocumentAndBlobs] document=${documentId}: ${failed}/${keys.length} storage objects failed to delete and are now orphaned`
    );
  }
  return true;
}
