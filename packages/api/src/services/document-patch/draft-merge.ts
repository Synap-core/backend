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

import { TRPCError } from "@trpc/server";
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
  mergeText3,
  type MergeConflict,
} from "@synap-core/markdown-core/merge";

/** The proposal field naming the checkpoint row its edit was drafted on. */
export const DRAFT_BASE_FIELD = "baseContentVersionId" as const;

/** The message of the checkpoint cut as a suggestion's base. */
export const DRAFT_BASE_CHECKPOINT_MESSAGE =
  "Checkpoint before a suggested change";

/** Does this document take a merge at approval? Pages never do. */
export function mergesDrafts(doc: { type: string }): boolean {
  return doc.type !== "html";
}

/** The base checkpoint a proposal payload recorded, or `undefined`. */
export function readDraftBase(data: unknown): string | undefined {
  if (!data || typeof data !== "object") return undefined;
  const value = (data as Record<string, unknown>)[DRAFT_BASE_FIELD];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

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
  revision: number
): Promise<string | undefined> {
  if (!mergesDrafts(doc)) return undefined;
  try {
    const claimed = await db.transaction((tx) =>
      claimDocumentRevision(tx, doc.id, revision, INHERIT_LAST_AUTHOR, {
        checkpoint: { message: DRAFT_BASE_CHECKPOINT_MESSAGE },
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

export type DraftMerge =
  | { kind: "merged"; markdown: string }
  | { kind: "conflict"; conflicts: MergeConflict[] };

/** Merge an edit drafted on `base` (`ours`) with the document as it is now (`theirs`). */
export function mergeDraft(
  base: string,
  ours: string,
  theirs: string
): DraftMerge {
  const m = mergeText3(base, ours, theirs);
  return m.merged === null
    ? { kind: "conflict", conflicts: m.conflicts }
    : { kind: "merged", markdown: m.merged };
}

/** The 1-based line numbers of the base where the conflicting regions start. */
export function conflictLines(conflicts: readonly MergeConflict[]): number[] {
  return conflicts.map((c) => c.baseLine + 1);
}

/**
 * The refusal of a merge that conflicts: CONFLICT, nothing written, the places
 * named. The proposal stays as it was asked; the writer drafts it again on the
 * document as it is now, or a person decides each place.
 */
export function draftConflictError(
  conflicts: readonly MergeConflict[]
): TRPCError {
  const lines = conflictLines(conflicts);
  const where =
    lines.length === 1
      ? `line ${lines[0]}`
      : `${lines.length} places (lines ${lines.slice(0, 5).join(", ")}${lines.length > 5 ? ", …" : ""})`;
  return new TRPCError({
    code: "CONFLICT",
    message:
      `This document changed after the edit was drafted, and the change touches the same lines as the edit at ${where} of the version it was drafted on. ` +
      "Nothing was applied. Draft the edit again on the document as it is now, or keep one side at each place.",
  });
}
