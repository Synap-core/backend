/**
 * Put back the entity BODIES a composite's `update_entity` ops rewrote (a
 * re-import of a changed file, `documentEdits` on the record): each through
 * `undoDocumentEdit`, only while the body still holds what the write left
 * (decision 6c5e9642). Runs after the revert's own transaction, so it never
 * throws: a body it cannot put back (edited since, gone, no right to edit it)
 * is returned as a skip the receipt names, and the rest of the undo stands.
 */

import { TRPCError } from "@trpc/server";
import type {
  DocumentEditRecord,
  DocumentEditSkip,
} from "../document-patch/document-edit-undo.js";
import type { DocumentEditUndoResult } from "../document-patch/undo-document-edit.js";

type UndoOne = (args: {
  edit: DocumentEditRecord;
  userId: string;
}) => Promise<DocumentEditUndoResult>;

export async function undoBodyEdits(
  edits: ReadonlyArray<DocumentEditRecord> | undefined,
  userId: string,
  /** Test seam: the one document-edit undo. */
  undoOne?: UndoOne
): Promise<DocumentEditSkip[]> {
  if (!edits || edits.length === 0) return [];
  const undo =
    undoOne ??
    (await import("../document-patch/undo-document-edit.js")).undoDocumentEdit;
  const skipped: DocumentEditSkip[] = [];
  for (const edit of edits) {
    try {
      skipped.push(...(await undo({ edit, userId })).skipped);
    } catch (err) {
      const code = err instanceof TRPCError ? err.code : undefined;
      skipped.push({
        target: {
          kind: "document_section",
          documentId: edit.documentId,
          sectionId: null,
          title: null,
        },
        reason:
          code === "FORBIDDEN"
            ? "not_owned"
            : code === "NOT_FOUND"
              ? "not_found"
              : "edited_since",
        detail: `the body was not put back: ${
          err instanceof Error ? err.message : String(err)
        }`,
      });
    }
  }
  return skipped;
}
