/**
 * DRAFT MERGE, the rules (pure, no database): which documents merge, where a
 * proposal's base is read from, how an edit drafted on one state of a
 * document combines with what was written since, line by line, and what a
 * conflict says. The door half (the base checkpoint at filing, the base read
 * at approval) is `draft-merge.ts`, which re-exports these.
 */

import { TRPCError } from "@trpc/server";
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
