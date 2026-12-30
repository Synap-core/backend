/**
 * The end of a document's 30-day undo window: the daily pass that removes
 * soft-deleted documents for good, row, versions and stored files.
 *
 * NEVER purged here:
 *   - a document with a RELEASE (any version of it, not only the current one):
 *     a release is permanent, so only a person's explicit act ends it;
 *   - a Library item: the Library's own pass empties it (`library/keep-alive`);
 *   - the body of a record, view or skill, a deleted one included: restoring
 *     that record must find its body.
 *
 * Each document is removed under the SAME conditions it was picked by
 * (`deleteDocumentAndBlobs({ onlyWhere })`), so one restored meanwhile is
 * kept, with its files. One failure is logged and leaves that document for the
 * next pass; the rest go on. `document.delete.completed` was owed when the
 * person deleted it: the purge owes no second one.
 */

import {
  db,
  and,
  asc,
  documents,
  drizzleSql,
  notLibraryItemWhere,
  notOwnedDocumentWhere,
} from "@synap/database";
import { LIBRARY_LIMITS } from "@synap-core/types/imports";
import { createLogger } from "@synap-core/core";
import { deleteDocumentAndBlobs } from "../../utils/delete-document-and-blobs.js";

const logger = createLogger({ module: "document-delete/purge" });

/** Documents purged in one pass at most (the next pass continues). */
export const DOCUMENT_PURGE_BATCH = 200;

/** No version of the document is a release: a release is never removed unasked. */
export function unreleasedDocumentWhere() {
  return and(
    drizzleSql`${documents.releasedVersionId} IS NULL`,
    drizzleSql`NOT EXISTS (
      SELECT 1 FROM document_versions v
       WHERE v.document_id = ${documents.id} AND v.kind = 'release')`
  )!;
}

/** Deleted long enough ago, and nothing keeps it. */
function purgeableDocumentWhere() {
  return and(
    drizzleSql`${documents.deletedAt} < now() - make_interval(days => ${LIBRARY_LIMITS.deleteUndoDays}::int)`,
    unreleasedDocumentWhere(),
    notLibraryItemWhere(documents.metadata),
    notOwnedDocumentWhere(documents.id)
  )!;
}

export async function purgeDeletedDocuments(): Promise<{
  purged: number;
  failed: number;
}> {
  const due = await db
    .select({ id: documents.id })
    .from(documents)
    .where(purgeableDocumentWhere())
    .orderBy(asc(documents.deletedAt))
    .limit(DOCUMENT_PURGE_BATCH);
  let purged = 0;
  let failed = 0;
  for (const { id } of due) {
    try {
      if (
        await deleteDocumentAndBlobs(id, {
          onlyWhere: purgeableDocumentWhere(),
        })
      )
        purged++;
    } catch (err) {
      failed++;
      logger.error(
        { err, documentId: id },
        "deleted document NOT purged: retried next pass"
      );
    }
  }
  return { purged, failed };
}
