/**
 * DRAFT MERGE — an edit drafted on one state of a document, approved after the
 * document moved (founder, 6 Dec 2026, decision c52814f3: "handle this kind of
 * Git conflict by comparing lines that are taken away, for example two
 * different drafts made separately that want to be merged").
 *
 * Before this, an approval was refused whenever the document had moved AT ALL
 * since the edit was drafted (`assertDocumentBaseRevision`, strict equality).
 * Every content write moves the revision, the live room's write-back
 * included, so one keystroke by the person failed every waiting suggestion,
 * even one about another section.
 *
 * Now, like git:
 *   base    the document as the edit was drafted on it: a checkpoint row cut
 *           (or matched) when the edit was filed, its id stamped on the
 *           proposal as `baseContentVersionId` (`checkpointDraftBase`);
 *   ours    the edit's ops rendered on that base: what the reviewer was shown;
 *   theirs  the document as it is now.
 * The ONE line-level three-way merge (`mergeText3`, markdown-core) combines
 * them: a region only one side changed takes that side; a region both
 * changed differently is a CONFLICT, refused with the places named, and
 * nothing is written (the proposal stays, never silently lost). The patch
 * floors run again on the merged text against the document as it is now
 * (`enforcePatchFloors`): a section the person took over since is theirs.
 *
 * Out of scope, on purpose: an HTML page (`type: "html"`) is never merged:
 * lines of a page are not prose, and half of one page spliced into another
 * is not a page. It keeps the strict rule. A proposal filed before bases
 * were recorded has no base to merge from: strict too.
 */

import {
  db,
  and,
  eq,
  documentVersions,
  claimDocumentRevision,
  DocumentRevisionConflictError,
  INHERIT_LAST_AUTHOR,
  readDocumentVersionContent,
} from "@synap/database";
import {
  DRAFT_BASE_CHECKPOINT_MESSAGE,
  mergesDrafts,
} from "./draft-merge-rules.js";

export {
  DRAFT_BASE_CHECKPOINT_MESSAGE,
  DRAFT_BASE_FIELD,
  conflictLines,
  draftConflictError,
  mergeDraft,
  mergesDrafts,
  readDraftBase,
  type DraftMerge,
} from "./draft-merge-rules.js";

/**
 * Record the document as the edit is drafted on it: a checkpoint-only claim
 * at the revision the writer read (no content written, the revision does not
 * move), which cuts a row only when the content drifted from the last one and
 * otherwise names the last one. Undefined when the document is a page, or
 * when it moved between the read and this claim (the proposal then keeps the
 * strict rule, as before). An edit applied at once reuses the same row as its
 * pre-image, so no history row is added for it.
 */
export async function checkpointDraftBase(
  doc: { id: string; type: string },
  revision: number,
  /** What the history says of a row cut here. */
  message: string = DRAFT_BASE_CHECKPOINT_MESSAGE
): Promise<string | undefined> {
  if (!mergesDrafts(doc)) return undefined;
  try {
    const claimed = await db.transaction((tx) =>
      claimDocumentRevision(tx, doc.id, revision, INHERIT_LAST_AUTHOR, {
        checkpoint: { message },
        skipIfUnchanged: true,
      })
    );
    return claimed.contentVersionId ?? undefined;
  } catch (err) {
    if (err instanceof DocumentRevisionConflictError) return undefined;
    throw err;
  }
}

/** The text of the base checkpoint, read only when it belongs to this document. */
export async function readDraftBaseContent(
  documentId: string,
  versionId: string
): Promise<string | null> {
  const [row] = await db
    .select()
    .from(documentVersions)
    .where(
      and(
        eq(documentVersions.id, versionId),
        eq(documentVersions.documentId, documentId)
      )
    )
    .limit(1);
  return row ? await readDocumentVersionContent(row) : null;
}
